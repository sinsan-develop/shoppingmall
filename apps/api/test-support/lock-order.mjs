import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { qaNames } from '../scripts/qa-fixture.ts';
import { runQaCatalogFixture } from '../scripts/qa-catalog-fixture.ts';
import { ProductSaleStops } from '../src/catalog/product-sale-stops.ts';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';

/** 고객 자료를 지운 뒤, QA 상품을 되돌리기 전에 실행할 정리 */
export const cleanups = [];

/** QA 상품과 역할별 계정을 만들고, 시험이 남긴 자료까지 지운다. */
export async function withCatalog(run) {
  const runId = randomBytes(4).toString('hex');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
  let seeded = false; let buyerId; let sellerAccountId; let productId;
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
    sellerAccountId = seller.accountId;
    const { requestId } = await new ProductSaleStops(pool).request(seller, productId, '잠금 순서 시험');
    const reserve = async (optionId = item.optionId) => {
      await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
        [buyerId, optionId]);
      return (await new CheckoutReservations(pool).start(buyerId, randomUUID())).id;
    };
    await run({ pool, buyerId, admin, seller, requestId, productId, optionId: item.optionId, reserve });
  } finally {
    // 판매자 계정으로 구매하는 시험도 있다
    for (const accountId of [buyerId, sellerAccountId].filter(Boolean)) {
      // 주문은 거절되어야 하지만, 회귀로 만들어졌을 때도 원래 실패가 드러나도록 먼저 지운다
      const orders = 'SELECT id FROM checkout_orders WHERE account_id=$1';
      const shipments = `SELECT id FROM shipment_orders WHERE checkout_order_id IN (${orders})`;
      for (const statement of [
        'DELETE FROM notification_jobs WHERE account_id=$1',
        `DELETE FROM order_promotion_allocations WHERE checkout_order_id IN (${orders})`,
        `DELETE FROM order_status_events WHERE checkout_order_id IN (${orders})`,
        `DELETE FROM shipment_fulfillments WHERE shipment_order_id IN (${shipments})`,
        `DELETE FROM shipment_order_lines WHERE shipment_order_id IN (${shipments})`,
        `DELETE FROM shipment_orders WHERE checkout_order_id IN (${orders})`,
        'DELETE FROM checkout_orders WHERE account_id=$1',
        'DELETE FROM promotion_uses WHERE account_id=$1',
        'DELETE FROM promotion_grants WHERE account_id=$1',
        'DELETE FROM restock_subscriptions WHERE account_id=$1',
        'DELETE FROM customer_favorites WHERE account_id=$1',
      ]) await pool.query(statement, [accountId]);
      await pool.query(`DELETE FROM checkout_reservation_lines WHERE reservation_id IN
        (SELECT id FROM checkout_reservations WHERE account_id=$1)`, [accountId]);
      await pool.query('DELETE FROM checkout_reservations WHERE account_id=$1', [accountId]);
      await pool.query('DELETE FROM customer_addresses WHERE account_id=$1', [accountId]);
    }
    for (const clean of cleanups.splice(0)) await clean(pool);
    if (productId) await pool.query('DELETE FROM product_sale_stop_requests WHERE product_id=$1', [productId]);
    if (seeded) await runQaCatalogFixture('reset', runId, process.env.DATABASE_URL);
    await pool.end();
  }
}

/** first가 pauseAfter(문장 그대로 또는 정규식)를 실행한 직후 멈춘 상태에서 second가 first를 기다리게 한 뒤 둘 다 끝낸다. */
export async function overlap(pool, pauseAfter, first, second, { mustWait = true } = {}) {
  let reached; let resume;
  const paused = new Promise((resolve) => { reached = resolve; });
  const resumed = new Promise((resolve) => { resume = resolve; });
  const pausingPool = { query: pool.query.bind(pool), connect: async () => {
    const client = await pool.connect();
    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    return { release: () => client.release(), query: async (sql, values) => {
      const result = await client.query(sql, values);
      if (typeof pauseAfter === 'string' ? sql === pauseAfter : pauseAfter.test(sql)) { reached(pid); await resumed; }
      return result;
    } };
  } };
  const running = [first(pausingPool)];
  running[0].catch(() => {});
  try {
    const pid = await Promise.race([paused, running[0].then(() => null)]);
    assert.ok(pid, 'the first operation must reach its pausing point');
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
    const waited = await Promise.race([running[1].then(() => false), waits()]);
    if (mustWait) assert.equal(waited, true, 'the second operation must wait for the first');
    resume();
    return await Promise.allSettled(running);
  } finally { resume(); await Promise.allSettled(running); }
}

export const outcomes = (results) => results.map((result) => result.status === 'fulfilled' ? 'ok'
  : result.reason?.code ?? result.reason?.message);
export const addAddress = async (pool, buyerId) => (await pool.query(`INSERT INTO customer_addresses
  (account_id,label,recipient_name,phone,postal_code,line1)
  VALUES ($1,'시험','받는 분','01000000000','12345','시험 주소') RETURNING id`, [buyerId])).rows[0].id;
