import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { ProductDrafts } from '../src/catalog/product-drafts.ts';
import { ProductReviews } from '../src/catalog/product-reviews.ts';
import { ProductSaleStops } from '../src/catalog/product-sale-stops.ts';
import { CustomerCart } from '../src/checkout/customer-cart.ts';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';
import { CustomerEngagement } from '../src/customer/engagement.ts';
import { InventoryService } from '../src/inventory/service.ts';
import { expirePendingOrders } from '../src/orders/expiry.ts';
import { submitPendingOrder } from '../src/orders/service.ts';
import { PromotionAdminService } from '../src/promotions/admin-service.ts';
import { addAddress, cleanups, outcomes, overlap, withCatalog } from '../test-support/lock-order.mjs';

const skip = !process.env.DATABASE_URL;
const productForUpdate = 'SELECT id FROM products WHERE id=$1 FOR UPDATE';
const productForShare = 'SELECT id FROM products WHERE id=$1 FOR SHARE';
const customer = (accountId) => ({ accountId, role: 'customer' });
const orderInput = async (pool, accountId, reservationId, change = {}) => ({ reservationId,
  addressId: await addAddress(pool, accountId), selections: {}, expectedPayableWon: 26000,
  idempotencyKey: randomUUID(), ...change });

/** 같은 상품의 재고 있는 둘째 옵션 */
async function addOption(pool, optionId) {
  const id = (await pool.query(`INSERT INTO product_options(revision_id,name,price_won,display_order)
    SELECT revision_id,'둘째',price_won,1 FROM product_options WHERE id=$1 RETURNING id`, [optionId])).rows[0].id;
  await pool.query('INSERT INTO inventory_levels(option_id,on_hand_quantity,sellable_quantity) VALUES ($1,5,5)', [id]);
  return id;
}

/** 첫 옵션은 품절이고 고객이 재입고 알림을 신청했으며, 판매자가 재고 증가를 요청한 상태 */
async function soldOutWithSubscriber({ pool, buyerId, seller, productId, optionId }) {
  const otherOptionId = await addOption(pool, optionId);
  const inventory = new InventoryService(pool);
  await inventory.setStock(seller, optionId, 0);
  await new CustomerEngagement(pool).addRestockSubscription(customer(buyerId), productId, optionId);
  const { requestId } = await inventory.setStock(seller, optionId, 9);
  return { otherOptionId, increaseId: requestId };
}
const restockJobs = async (pool, accountId) => (await pool.query(`SELECT count(*)::int AS n FROM notification_jobs
  WHERE account_id=$1 AND kind='restock_available'`, [accountId])).rows[0].n;

test('a seller can save stock while a customer orders the same product', { skip },
  () => withCatalog(async ({ pool, buyerId, seller, optionId, reserve }) => {
    const input = await orderInput(pool, buyerId, await reserve());
    const results = await overlap(pool, productForUpdate,
      (pausing) => submitPendingOrder(pausing, buyerId, input),
      () => new InventoryService(pool).setStock(seller, optionId, 4));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('a restock approval notifies a customer who is starting checkout of the same product', { skip },
  () => withCatalog(async (qa) => {
    const { pool, buyerId, admin } = qa;
    const { otherOptionId, increaseId } = await soldOutWithSubscriber(qa);
    await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
      [buyerId, otherOptionId]);
    const results = await overlap(pool, productForShare,
      (pausing) => new InventoryService(pausing).approveIncrease(admin, increaseId),
      () => new CheckoutReservations(pool).start(buyerId, randomUUID(), true));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
    assert.equal(await restockJobs(pool, buyerId), 1);
  }));

test('a restock approval notifies a customer whose unpaid order is expiring', { skip },
  () => withCatalog(async (qa) => {
    const { pool, buyerId, admin, reserve } = qa;
    const { otherOptionId, increaseId } = await soldOutWithSubscriber(qa);
    const reservationId = await reserve(otherOptionId);
    await submitPendingOrder(pool, buyerId, await orderInput(pool, buyerId, reservationId));
    for (const [table, column] of [['checkout_orders', 'reservation_id'], ['checkout_reservations', 'id']])
      await pool.query(`UPDATE ${table} SET created_at=clock_timestamp()-interval '16 minutes',
        expires_at=clock_timestamp()-interval '1 second' WHERE ${column}=$1`, [reservationId]);
    const results = await overlap(pool, productForShare,
      (pausing) => new InventoryService(pausing).approveIncrease(admin, increaseId),
      () => expirePendingOrders(pool, 10));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
    assert.equal(results[1].value, 1);
    assert.equal(await restockJobs(pool, buyerId), 1);
  }));

test('one operator can approve a stock increase and cancel a reservation of the same product together', { skip },
  () => withCatalog(async ({ pool, admin, seller, optionId, reserve }) => {
    const reservationId = await reserve();
    const { requestId } = await new InventoryService(pool).setStock(seller, optionId, 9);
    const results = await overlap(pool, productForShare,
      (pausing) => new InventoryService(pausing).approveIncrease(admin, requestId),
      () => new CheckoutReservations(pool).cancel(admin.accountId, reservationId, '운영 취소'));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
    assert.equal(results[1].value.status, 'CANCELLED');
  }));

test('an operator can approve a stock increase while putting the same option in their own cart', { skip },
  () => withCatalog(async ({ pool, admin, seller, optionId }) => {
    const { requestId } = await new InventoryService(pool).setStock(seller, optionId, 9);
    const results = await overlap(pool, 'SELECT 1 FROM product_options WHERE id=$1 FOR UPDATE',
      (pausing) => new InventoryService(pausing).approveIncrease(admin, requestId),
      () => new CustomerCart(pool).set(admin.accountId, optionId, 1));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('an operator can issue a coupon to a customer who is ordering with the same campaign', { skip },
  () => withCatalog(async ({ pool, buyerId, admin, reserve }) => {
    const campaignId = (await pool.query(`INSERT INTO promotion_campaigns
      (title,kind,direct_issue_limit,total_use_limit,per_account_use_limit,created_by_account_id)
      VALUES ('QA 직접 발급','goods_discount',5,5,5,$1) RETURNING id`, [admin.accountId])).rows[0].id;
    cleanups.push(async (db) => {
      await db.query('DELETE FROM promotion_codes WHERE version_id IN (SELECT id FROM promotion_versions WHERE campaign_id=$1)',
        [campaignId]);
      await db.query('DELETE FROM promotion_versions WHERE campaign_id=$1', [campaignId]);
      await db.query('DELETE FROM promotion_campaigns WHERE id=$1', [campaignId]);
    });
    const versionId = (await pool.query(`INSERT INTO promotion_versions
      (campaign_id,version,scope,starts_at,ends_at,amount_kind,amount_value,created_by_account_id)
      VALUES ($1,1,'all',now()-interval '1 hour',now()+interval '1 day','fixed',5000,$2)
      RETURNING id`, [campaignId, admin.accountId])).rows[0].id;
    const code = `QA${randomBytes(6).toString('hex').toUpperCase()}`;
    await pool.query('INSERT INTO promotion_codes(version_id,code) VALUES ($1,$2)', [versionId, code]);
    const input = await orderInput(pool, buyerId, await reserve(),
      { selections: { goodsCoupon: { code } }, expectedPayableWon: 21000 });
    const results = await overlap(pool, /FROM promotion_campaigns WHERE id=\$1 FOR UPDATE/,
      (pausing) => new PromotionAdminService(pausing).issue(admin, campaignId, buyerId, 'QA 발급', randomUUID()),
      () => submitPendingOrder(pool, buyerId, input));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('a customer can add a favorite while ordering the same product', { skip },
  () => withCatalog(async ({ pool, buyerId, productId, reserve }) => {
    const input = await orderInput(pool, buyerId, await reserve());
    const results = await overlap(pool, productForUpdate,
      (pausing) => submitPendingOrder(pausing, buyerId, input),
      () => new CustomerEngagement(pool).addFavorite(customer(buyerId), productId));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('a seller can check out the product that another customer is ordering', { skip },
  () => withCatalog(async ({ pool, buyerId, seller, optionId, reserve }) => {
    const input = await orderInput(pool, buyerId, await reserve());
    await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
      [seller.accountId, optionId]);
    const results = await overlap(pool, productForUpdate,
      (pausing) => submitPendingOrder(pausing, buyerId, input),
      () => new CheckoutReservations(pool).start(seller.accountId, randomUUID()));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('one seller can request a sale stop and save stock of the same product together', { skip },
  () => withCatalog(async ({ pool, seller, requestId, productId, optionId }) => {
    await pool.query('DELETE FROM product_sale_stop_requests WHERE id=$1', [requestId]);
    const results = await overlap(pool, 'SELECT seller_id FROM products WHERE id=$1 FOR UPDATE',
      (pausing) => new ProductSaleStops(pausing).request(seller, productId, '동시 요청'),
      () => new InventoryService(pool).setStock(seller, optionId, 4));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('a customer can request a restock notice while starting checkout of another option', { skip },
  () => withCatalog(async ({ pool, buyerId, seller, productId, optionId }) => {
    const otherOptionId = await addOption(pool, optionId);
    await new InventoryService(pool).setStock(seller, optionId, 0);
    await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
      [buyerId, otherOptionId]);
    const results = await overlap(pool, productForShare,
      (pausing) => new CustomerEngagement(pausing).addRestockSubscription(customer(buyerId), productId, optionId),
      () => new CheckoutReservations(pool).start(buyerId, randomUUID()));
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
  }));

test('an approval wins over a seller deleting the same submitted revision', { skip },
  () => withCatalog(async ({ pool, admin, seller, productId }) => {
    const id = (await pool.query(`INSERT INTO products(seller_id,category_id)
      SELECT seller_id,category_id FROM products WHERE id=$1 RETURNING id`, [productId])).rows[0].id;
    cleanups.push(async (db) => {
      const revisions = 'SELECT id FROM product_revisions WHERE product_id=$1';
      for (const statement of ['DELETE FROM product_publications WHERE product_id=$1',
        `DELETE FROM product_images WHERE revision_id IN (${revisions})`,
        `DELETE FROM product_options WHERE revision_id IN (${revisions})`,
        'DELETE FROM product_revisions WHERE product_id=$1', 'DELETE FROM products WHERE id=$1'])
        await db.query(statement, [id]);
    });
    const revisionId = (await pool.query(`INSERT INTO product_revisions
      (product_id,version,title,description,origin_label,shipping_mode,status,proposed_by_account_id)
      VALUES ($1,1,'QA 검토','QA 전용 가상 상품','가상 산지','seller_direct','pending',$2) RETURNING id`,
    [id, seller.accountId])).rows[0].id;
    await pool.query("INSERT INTO product_options(revision_id,name,price_won,display_order) VALUES ($1,'기본',1000,0)",
      [revisionId]);
    await pool.query(`INSERT INTO product_images(revision_id,object_key,purpose,mime_type,size_bytes)
      VALUES ($1,$2,'thumbnail','image/webp',4)`, [revisionId, `qa/${randomUUID()}.webp`]);
    const results = await overlap(pool, /product_revisions r\s+JOIN products p ON p\.id=r\.product_id WHERE r\.id=\$1 FOR UPDATE OF r/,
      (pausing) => new ProductReviews(pausing).approve(admin, revisionId,
        { read: async () => Buffer.alloc(4) }, async () => {}),
      () => new ProductDrafts(pool).deleteDraft(seller, id, revisionId));
    assert.deepEqual(outcomes(results), ['ok', 'Draft required']);
  }));

for (const ordered of [false, true]) test(`a customer whose ${ordered ? 'unpaid order' : 'reservation'
} ran out can check out a new cart while another customer checks out both products`, { skip },
() => withCatalog(async ({ pool, buyerId, seller, optionId }) => {
  // DB가 정한 번호 순서에서 뒤인 상품을 먼저 예약하고, 새 장바구니에는 앞인 상품을 담는다
  const otherId = (await pool.query(`SELECT o.id FROM product_options o
    JOIN product_revisions r ON r.id=o.revision_id
    WHERE r.title=(SELECT replace(r2.title,'고추','양파') FROM product_options o2
      JOIN product_revisions r2 ON r2.id=o2.revision_id WHERE o2.id=$1)`, [optionId])).rows[0].id;
  const [low, high] = (await pool.query(`SELECT o.id FROM product_options o
    JOIN product_revisions r ON r.id=o.revision_id WHERE o.id=ANY($1::uuid[]) ORDER BY r.product_id`,
  [[optionId, otherId]])).rows.map((row) => row.id);
  const fillCart = async (accountId, optionIds) => {
    await pool.query('DELETE FROM customer_cart_items WHERE account_id=$1', [accountId]);
    for (const id of optionIds) await pool.query(
      'INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)', [accountId, id]);
  };
  await fillCart(buyerId, [high]);
  const old = await new CheckoutReservations(pool).start(buyerId, randomUUID(), true);
  if (ordered) await submitPendingOrder(pool, buyerId, await orderInput(pool, buyerId, old.id,
    { expectedPayableWon: old.quote.totalWon }));
  for (const [table, column] of [['checkout_orders', 'reservation_id'], ['checkout_reservations', 'id']])
    await pool.query(`UPDATE ${table} SET created_at=clock_timestamp()-interval '16 minutes',
      expires_at=clock_timestamp()-interval '1 second' WHERE ${column}=$1`, [old.id]);
  await fillCart(buyerId, [low]);
  await fillCart(seller.accountId, [low, high]);
  const results = await overlap(pool, productForUpdate,
    (pausing) => new CheckoutReservations(pausing).start(buyerId, randomUUID()),
    () => new CheckoutReservations(pool).start(seller.accountId, randomUUID()));
  assert.deepEqual(outcomes(results), ['ok', 'ok']);
  assert.deepEqual(results[0].value.lines, [{ optionId: low, quantity: 1 }]);
  assert.equal(results[1].value.lines.length, 2);
  assert.equal((await pool.query('SELECT status FROM checkout_reservations WHERE id=$1', [old.id])).rows[0].status,
    'EXPIRED');
  assert.deepEqual((await pool.query('SELECT status FROM checkout_orders WHERE reservation_id=$1', [old.id])).rows,
    ordered ? [{ status: 'EXPIRED' }] : []);
}));
