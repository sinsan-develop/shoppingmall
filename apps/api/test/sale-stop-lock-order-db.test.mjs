import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { qaNames } from '../scripts/qa-fixture.ts';
import { runQaCatalogFixture } from '../scripts/qa-catalog-fixture.ts';
import { ProductSaleStops } from '../src/catalog/product-sale-stops.ts';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';
import { InventoryService } from '../src/inventory/service.ts';
import { submitPendingOrder } from '../src/orders/service.ts';

const cleanups = [];

async function withCatalog(run) {
  const runId = randomBytes(4).toString('hex');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
  let seeded = false; let buyerId; let productId;
  try {
    await runQaCatalogFixture('seed', runId, process.env.DATABASE_URL, 'test-only-password-12345');
    seeded = true;
    const emails = qaNames(runId).emails;
    const accounts = new Map((await pool.query(`SELECT identifier,account_id AS id FROM account_identities
      WHERE kind='email' AND identifier=ANY($1::text[])`, [emails])).rows.map((row) => [row.identifier, row.id]));
    buyerId = accounts.get(emails[0]);
    const item = (await pool.query(`SELECT o.id AS "optionId",p.id AS "productId",p.seller_id AS "sellerId"
      FROM product_options o JOIN product_revisions r ON r.id=o.revision_id
      JOIN products p ON p.id=r.product_id WHERE r.title=$1`, [`qa-${runId}-고추`])).rows[0];
    productId = item.productId;
    const admin = { accountId: accounts.get(emails[4]), role: 'admin' };
    const seller = { accountId: accounts.get(emails[1]), role: 'seller', sellerId: item.sellerId };
    const { requestId } = await new ProductSaleStops(pool).request(seller, productId, '잠금 순서 시험');
    const reserve = async () => {
      await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
        [buyerId, item.optionId]);
      return (await new CheckoutReservations(pool).start(buyerId, randomUUID())).id;
    };
    await run({ pool, buyerId, admin, seller, requestId, optionId: item.optionId, reserve });
  } finally {
    if (buyerId) {
      // 주문은 거절되어야 하지만, 회귀로 만들어졌을 때도 원래 실패가 드러나도록 먼저 지운다
      const orders = 'SELECT id FROM checkout_orders WHERE account_id=$1';
      const shipments = `SELECT id FROM shipment_orders WHERE checkout_order_id IN (${orders})`;
      for (const statement of [
        "DELETE FROM notification_jobs WHERE account_id=$1 AND kind='order_submitted'",
        `DELETE FROM order_promotion_allocations WHERE checkout_order_id IN (${orders})`,
        `DELETE FROM order_status_events WHERE checkout_order_id IN (${orders})`,
        `DELETE FROM shipment_fulfillments WHERE shipment_order_id IN (${shipments})`,
        `DELETE FROM shipment_order_lines WHERE shipment_order_id IN (${shipments})`,
        `DELETE FROM shipment_orders WHERE checkout_order_id IN (${orders})`,
        'DELETE FROM checkout_orders WHERE account_id=$1',
        'DELETE FROM promotion_uses WHERE account_id=$1',
        'DELETE FROM promotion_grants WHERE account_id=$1',
      ]) await pool.query(statement, [buyerId]);
      await pool.query(`DELETE FROM checkout_reservation_lines WHERE reservation_id IN
        (SELECT id FROM checkout_reservations WHERE account_id=$1)`, [buyerId]);
      await pool.query('DELETE FROM checkout_reservations WHERE account_id=$1', [buyerId]);
      await pool.query('DELETE FROM customer_addresses WHERE account_id=$1', [buyerId]);
    }
    for (const clean of cleanups.splice(0)) await clean(pool);
    if (productId) await pool.query('DELETE FROM product_sale_stop_requests WHERE product_id=$1', [productId]);
    if (seeded) await runQaCatalogFixture('reset', runId, process.env.DATABASE_URL);
    await pool.end();
  }
}

/** first가 pauseAfter를 실행한 직후 멈춘 상태에서 second가 first를 기다리게 한 뒤 둘 다 끝낸다. */
async function overlap(pool, pauseAfter, first, second) {
  let reached; let resume;
  const paused = new Promise((resolve) => { reached = resolve; });
  const resumed = new Promise((resolve) => { resume = resolve; });
  const pausingPool = { query: pool.query.bind(pool), connect: async () => {
    const client = await pool.connect();
    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    return { release: () => client.release(), query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (sql === pauseAfter) { reached(pid); await resumed; }
      return result;
    } };
  } };
  const running = [first(pausingPool)];
  running[0].catch(() => {});
  try {
    const pid = await Promise.race([paused, running[0].then(() => null)]);
    assert.ok(pid, 'the first operation must reach its product lock');
    running.push(second());
    running[1].catch(() => {});
    const waits = async () => {
      for (let i = 0; i < 80; i++) {
        if ((await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
          WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked`, [pid])).rows[0].blocked) return true;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return false;
    };
    // 기다리기 전에 끝나거나 실패하면 그 결과를 그대로 드러낸다
    assert.equal(await Promise.race([running[1].then(() => false), waits()]), true,
      'the second operation must wait for the first');
    resume();
    return await Promise.allSettled(running);
  } finally { resume(); await Promise.allSettled(running); }
}

const outcomes = (results) => results.map((result) => result.status === 'fulfilled' ? 'ok'
  : result.reason?.code ?? result.reason?.message);
const addAddress = async (pool, buyerId) => (await pool.query(`INSERT INTO customer_addresses
  (account_id,label,recipient_name,phone,postal_code,line1)
  VALUES ($1,'시험','받는 분','01000000000','12345','시험 주소') RETURNING id`, [buyerId])).rows[0].id;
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
    assert.deepEqual(outcomes(results), ['ok', '40001']);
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
  assert.deepEqual(outcomes(results), ['ok', 'ok']);
  assert.equal(results[1].value.status, 'CANCELLED');
  assert.match(results[1].value.endReason, /^판매중지 승인/);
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
