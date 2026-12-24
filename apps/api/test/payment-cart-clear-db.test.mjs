import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { qaNames } from '../scripts/qa-fixture.ts';
import { runQaCatalogFixture } from '../scripts/qa-catalog-fixture.ts';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';
import { submitPendingOrder } from '../src/orders/service.ts';
import { MockPaymentAdapter } from '../src/payments/mock-adapter.ts';
import { recordVerifiedPaymentEvent, startPaymentAttempt } from '../src/payments/service.ts';
import { processVerifiedPaymentEvent } from '../src/payments/processor.ts';

// 결제한 상품이 장바구니에 남으면 고객이 모르고 한 번 더 결제할 수 있다
test('paying an order takes only its own items out of the cart', {
  skip: !process.env.CART_CLEAR_TEST_DB_SYSTEM_ID,
}, async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
  try {
    const identity = (await pool.query(`SELECT current_database() AS name,
      system_identifier::text AS system_id FROM pg_control_system()`)).rows[0];
    assert.deepEqual(identity, { name: 'shoppingmall',
      system_id: process.env.CART_CLEAR_TEST_DB_SYSTEM_ID });
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    const runId = randomBytes(4).toString('hex');
    await runQaCatalogFixture('seed', runId, process.env.DATABASE_URL, 'test-only-password-12345');
    const names = qaNames(runId);
    const buyer = (await pool.query('SELECT account_id FROM account_identities WHERE identifier=$1',
      [names.emails[0]])).rows[0].account_id;
    const option = (await pool.query(`SELECT option.id FROM product_options option
      JOIN product_revisions rev ON rev.id=option.revision_id WHERE rev.title=$1`,
    [`qa-${runId}-고추`])).rows[0].id;
    await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
      [buyer, option]);
    const address = (await pool.query(`INSERT INTO customer_addresses
      (account_id,label,recipient_name,phone,postal_code,line1)
      VALUES ($1,'시험','받는 분','01000000000','12345','시험 주소') RETURNING id`,
    [buyer])).rows[0].id;
    const hold = await new CheckoutReservations(pool).start(buyer, randomUUID());
    const order = await submitPendingOrder(pool, buyer, { reservationId: hold.id,
      addressId: address, selections: {}, expectedPayableWon: 26000,
      idempotencyKey: randomUUID() });
    const attempt = await startPaymentAttempt(pool, buyer, order.id, randomUUID(), 'approve',
      { APP_ENV: 'development', PAYMENT_MODE: 'mock' });
    const providerOrderId = (await pool.query('SELECT provider_order_id FROM payment_attempts WHERE id=$1',
      [attempt.id])).rows[0].provider_order_id;
    const cart = async () => (await pool.query(`SELECT option_id AS id,quantity FROM customer_cart_items
      WHERE account_id=$1 ORDER BY created_at`, [buyer])).rows;
    const settle = async (outcome, target) => processVerifiedPaymentEvent(pool,
      (await recordVerifiedPaymentEvent(pool, target.id, new MockPaymentAdapter().verify(target.key, outcome))).id);
    // 거절되면 다시 결제할 수 있도록 장바구니를 그대로 둔다
    assert.equal((await settle('decline', { id: attempt.id, key: providerOrderId })).processingStatus, 'APPLIED');
    assert.deepEqual(await cart(), [{ id: option, quantity: 1 }]);
    // 예약에 없던 상품과 다른 고객의 같은 상품은 건드리지 않는다
    const other = (await pool.query('SELECT id FROM product_options WHERE id<>$1 LIMIT 1', [option])).rows[0].id;
    const neighbour = (await pool.query('SELECT account_id FROM account_identities WHERE identifier=$1',
      [names.emails[1]])).rows[0].account_id;
    await pool.query(`INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,3),($3,$4,2)`,
      [buyer, other, neighbour, option]);
    const retry = await startPaymentAttempt(pool, buyer, order.id, randomUUID(), 'approve',
      { APP_ENV: 'development', PAYMENT_MODE: 'mock' });
    const twin = await startPaymentAttempt(pool, buyer, order.id, randomUUID(), 'approve',
      { APP_ENV: 'development', PAYMENT_MODE: 'mock' });
    const key = (await pool.query('SELECT provider_order_id FROM payment_attempts WHERE id=$1',
      [retry.id])).rows[0].provider_order_id;
    assert.equal((await settle('approve', { id: retry.id, key })).processingStatus, 'APPLIED');
    assert.equal((await pool.query('SELECT status FROM checkout_orders WHERE id=$1', [order.id])).rows[0].status, 'PAID');
    assert.deepEqual(await cart(), [{ id: other, quantity: 3 }]);
    assert.deepEqual((await pool.query('SELECT quantity FROM customer_cart_items WHERE account_id=$1', [neighbour])).rows,
      [{ quantity: 2 }]);
    // 다른 창에서 함께 시작한 결제까지 승인되면 돈을 두 번 받은 것일 수 있다. 관제가 볼 수 있게 시도에도 표시한다
    const twinKey = (await pool.query('SELECT provider_order_id FROM payment_attempts WHERE id=$1',
      [twin.id])).rows[0].provider_order_id;
    assert.equal((await settle('approve', { id: twin.id, key: twinKey })).processingStatus, 'REVIEW_REQUIRED');
    const attempts = (await pool.query(`SELECT id,status,ended_at IS NOT NULL AS ended FROM payment_attempts
      WHERE id=ANY($1::uuid[])`, [[retry.id, twin.id]])).rows;
    assert.deepEqual(attempts.find(({ id }) => id === twin.id), { id: twin.id, status: 'REVIEW_REQUIRED', ended: true });
    assert.equal(attempts.find(({ id }) => id === retry.id).status, 'APPROVED');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM settlement_events
      WHERE checkout_order_id=$1 AND kind='sale'`, [order.id])).rows[0].n, 1);
  } finally {
    // This suite runs only in its own tmpfs PostgreSQL container. Immutable test rows
    // stay until that exact container and network are removed after the suite.
    await pool.end();
  }
});
