import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { insertPendingFulfillment, openPaymentFulfillments } from '../src/fulfillment/repository.js';
import { refundUiDatabaseName, refundUiEmails, runRefundUiFixture } from './qa-refund-ui-fixture.js';

const runId = 'a0150026';
const protectedSystemId = '7622490131194466339';
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, refundUiDatabaseName(runId));
  assert.equal(target.id, process.env.QA_W26_DB_SYSTEM_ID);
  assert.notEqual(target.id, protectedSystemId);
  if (process.argv[2] === 'seed') {
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 28);
    const password = randomBytes(24).toString('hex');
    const seeded = await runRefundUiFixture('seed', runId, process.env.DATABASE_URL!, password);
    assert.ok(seeded && 'orderId' in seeded);
    // S4 시험자료에는 S5 출고 행이 없으므로 제품 함수로 결제완료 직후의 READY 상태를 만든다.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const event = (await client.query(`SELECT e.id FROM payment_events e
        JOIN payment_attempts a ON a.id=e.payment_attempt_id WHERE a.checkout_order_id=$1`,
      [seeded.orderId])).rows[0];
      await insertPendingFulfillment(client, seeded.shipmentId,
        { fulfillmentSellerId: seeded.sellerId, cutoffTime: '14:00' });
      await openPaymentFulfillments(client,
        [{ shipmentOrderId: seeded.shipmentId, cutoffTime: '14:00' }], event.id, new Date());
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    const [customer, , admin] = refundUiEmails(runId);
    await writeFile('/work/w26-manifest.json', JSON.stringify({ systemId: target.id,
      orderId: seeded.orderId, shipmentId: seeded.shipmentId, optionId: seeded.optionId }),
    { mode: 0o600, flag: 'wx' });
    await writeFile('/work/w26-credential.json', JSON.stringify({ customer, admin, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W26_REFUND_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const row = (await pool.query(`SELECT
      (SELECT json_agg(json_build_object('status',c.status,'reason',c.decision_reason,'admin',i.identifier,
        'decided',c.decided_at IS NOT NULL)) FROM refund_cases c
        LEFT JOIN account_identities i ON i.account_id=c.decision_by AND i.kind='email') AS cases,
      (SELECT json_agg(json_build_object('from',from_status,'to',to_status,'role',actor_role,'reason',reason)
        ORDER BY created_at,id) FROM refund_case_events) AS events,
      (SELECT count(*)::int FROM refund_attempts) AS "refundAttempts",
      (SELECT count(*)::int FROM refund_events) AS "refundEvents",
      (SELECT json_agg(json_build_object('status',status,'payable',payable_won)) FROM checkout_orders) AS orders,
      (SELECT json_agg(json_build_object('onHand',on_hand_quantity,'sellable',sellable_quantity))
        FROM inventory_levels) AS inventory`)).rows[0];
    console.info(`W26_DB=${JSON.stringify(row)}`);
  } else throw new Error('usage: qa-w26-refund.ts seed|verify');
} finally { await pool.end(); }
