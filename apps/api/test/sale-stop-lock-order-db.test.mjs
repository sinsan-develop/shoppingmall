import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { ProductSaleStops } from '../src/catalog/product-sale-stops.ts';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';
import { InventoryService } from '../src/inventory/service.ts';
import { submitPendingOrder } from '../src/orders/service.ts';
import { startPaymentAttempt } from '../src/payments/service.ts';
import { addAddress, cleanups, outcomes, overlap, withCatalog } from '../test-support/lock-order.mjs';

const stopHoldsProduct = 'SELECT id FROM products WHERE id=$1 FOR UPDATE';

test('an order submitted during a sale-stop approval is refused without breaking the approval', {
  skip: !process.env.DATABASE_URL,
}, () => withCatalog(async ({ pool, buyerId, admin, requestId, reserve }) => {
  const reservationId = await reserve();
  const addressId = await addAddress(pool, buyerId);
  const results = await overlap(pool, stopHoldsProduct,
    (pausing) => new ProductSaleStops(pausing).approve(admin, requestId),
    () => submitPendingOrder(pool, buyerId, { reservationId, addressId, selections: {},
      expectedPayableWon: 26000, idempotencyKey: randomUUID() }));
  assert.deepEqual(outcomes(results), ['ok', 'Order conflict']);
  assert.equal((await pool.query('SELECT status FROM checkout_reservations WHERE id=$1',
    [reservationId])).rows[0].status, 'CANCELLED');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM checkout_orders WHERE account_id=$1',
    [buyerId])).rows[0].n, 0);
}));

// 화면은 409를 '주문이 만들어지지 않았다'로 읽는다. 첫 요청이 주문을 만들었으면 409로 답하면 안 된다
test('a retried coupon-code order is not reported as refused while the first request creates it', {
  skip: !process.env.DATABASE_URL,
}, () => withCatalog(async ({ pool, buyerId, admin, reserve }) => {
  let campaignId; let versionId;
  try {
    campaignId = (await pool.query(`INSERT INTO promotion_campaigns
      (title,kind,total_use_limit,per_account_use_limit,created_by_account_id)
      VALUES ('QA 재시도','goods_discount',5,5,$1) RETURNING id`, [admin.accountId])).rows[0].id;
    versionId = (await pool.query(`INSERT INTO promotion_versions
      (campaign_id,version,scope,starts_at,ends_at,amount_kind,amount_value,created_by_account_id)
      VALUES ($1,1,'all',now()-interval '1 hour',now()+interval '1 day','fixed',5000,$2)
      RETURNING id`, [campaignId, admin.accountId])).rows[0].id;
    const code = `QA${randomBytes(6).toString('hex').toUpperCase()}`;
    await pool.query('INSERT INTO promotion_codes(version_id,code) VALUES ($1,$2)', [versionId, code]);
    const input = { reservationId: await reserve(), addressId: await addAddress(pool, buyerId),
      selections: { goodsCoupon: { code } }, expectedPayableWon: 21000, idempotencyKey: randomUUID() };
    const results = await overlap(pool, 'SELECT id FROM accounts WHERE id=$1 FOR NO KEY UPDATE',
      (pausing) => submitPendingOrder(pausing, buyerId, input),
      () => submitPendingOrder(pool, buyerId, input));
    // 같은 쿠폰 주문은 차례로 처리되므로 재시도는 앞서 만든 주문을 그대로 받는다
    assert.deepEqual(outcomes(results), ['ok', 'ok']);
    assert.equal(results[1].value.id, results[0].value.id);
    assert.equal((await submitPendingOrder(pool, buyerId, input)).id, results[0].value.id);
  } finally {
    // 할인 사용 기록은 주문과 함께 지워야 하므로 캠페인은 고객 자료를 정리한 뒤 지운다
    cleanups.push(async (db) => {
      await db.query('DELETE FROM promotion_codes WHERE version_id=$1', [versionId]);
      await db.query('DELETE FROM promotion_versions WHERE campaign_id=$1', [campaignId]);
      await db.query('DELETE FROM promotion_campaigns WHERE id=$1', [campaignId]);
    });
  }
}));

test('an operator cancelling a reservation during a sale-stop approval sees it already ended', {
  skip: !process.env.DATABASE_URL,
}, () => withCatalog(async ({ pool, admin, seller, requestId, reserve }) => {
  const reservationId = await reserve();
  const results = await overlap(pool, stopHoldsProduct,
    (pausing) => new ProductSaleStops(pausing).approve(admin, requestId),
    // 판매중지는 자기 관리자 계정도 잠그므로 다른 계정으로 취소한다(역할 검사는 컨트롤러가 한다)
    () => new CheckoutReservations(pool).cancel(seller.accountId, reservationId, '운영 취소'));
  assert.deepEqual(outcomes(results), ['ok', 'Reservation already ended']);
  const ended = (await pool.query('SELECT status,end_reason FROM checkout_reservations WHERE id=$1', [reservationId])).rows[0];
  assert.equal(ended.status, 'CANCELLED');
  assert.match(ended.end_reason, /^판매중지 승인/);
}));

test('a pending order whose reservation a sale stop cancelled cannot start a payment', {
  skip: !process.env.DATABASE_URL,
}, () => withCatalog(async ({ pool, buyerId, admin, requestId, reserve }) => {
  const order = await submitPendingOrder(pool, buyerId, { reservationId: await reserve(),
    addressId: await addAddress(pool, buyerId), selections: {}, expectedPayableWon: 26000, idempotencyKey: randomUUID() });
  await new ProductSaleStops(pool).approve(admin, requestId);
  await assert.rejects(startPaymentAttempt(pool, buyerId, order.id, randomUUID(), 'approve',
    { APP_ENV: 'development', PAYMENT_MODE: 'mock' }), /Reservation cancelled/);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM payment_attempts WHERE checkout_order_id=$1',
    [order.id])).rows[0].n, 0);
  assert.equal((await pool.query('SELECT status FROM checkout_orders WHERE id=$1', [order.id])).rows[0].status,
    'PENDING_PAYMENT');
}));

// 미결제 주문 만료 작업도 같은 순서로 잠가야 운영자 취소와 맞물리지 않는다
test('a reservation expiring during an operator cancellation ends once', {
  skip: !process.env.DATABASE_URL,
}, () => withCatalog(async ({ pool, buyerId, admin, reserve }) => {
  const reservationId = await reserve();
  const results = await overlap(pool, stopHoldsProduct,
    (pausing) => new CheckoutReservations(pausing).cancel(admin.accountId, reservationId, '운영 취소'),
    async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await new CheckoutReservations(pool).expireInTransaction(client, buyerId, reservationId);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    });
  assert.deepEqual(outcomes(results), ['ok', 'ok']);
  assert.equal((await pool.query('SELECT status FROM checkout_reservations WHERE id=$1',
    [reservationId])).rows[0].status, 'CANCELLED');
}));

test('one operator can approve a stock increase and a sale stop of the same product together', {
  skip: !process.env.DATABASE_URL,
}, () => withCatalog(async ({ pool, admin, seller, requestId, optionId }) => {
  const increase = await new InventoryService(pool).setStock(seller, optionId, 9);
  const results = await overlap(pool, 'SELECT id FROM products WHERE id=$1 FOR SHARE',
    (pausing) => new InventoryService(pausing).approveIncrease(admin, increase.requestId),
    () => new ProductSaleStops(pool).approve(admin, requestId));
  assert.deepEqual(outcomes(results), ['ok', 'ok']);
  assert.equal(results[0].value.sellable, 9);
}));
