import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runSupportUiFixture } from './qa-support-ui-fixture.js';

const runId = 'a0150029';
const databaseUrl = process.env.DATABASE_URL!;
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, `shoppingmall_s52_support_ui_${runId}`);
  assert.equal(target.id, process.env.S52_SUPPORT_UI_DB_SYSTEM_ID);
  assert.notEqual(target.id, '7622490131194466339');
  if (process.argv[2] === 'seed') {
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 28);
    const password = randomBytes(24).toString('hex');
    const fixture = await runSupportUiFixture('seed', runId, databaseUrl, password, undefined, target.id);
    assert.ok('orderId' in fixture);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, orderId: fixture.orderId,
      productId: fixture.productId, optionId: fixture.optionId }), { mode: 0o600, flag: 'wx' });
    const [customer, , seller, , admin] = fixture.emails;
    await writeFile('/work/credential.json', JSON.stringify({ customer, seller, admin, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W29_CLAIM_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const rows = (await pool.query(`SELECT c.kind,c.status,c.decision_reason AS reason,
      c.goods_refund_won AS won,
      (SELECT json_agg(e.action ORDER BY e.event_seq) FROM support_claim_events e WHERE e.claim_id=c.id) AS events,
      (SELECT json_agg(json_build_object('status',r.status,'goods',r.goods_refund_won,'shipping',r.shipping_refund_won,
        'attempts',(SELECT count(*) FROM refund_attempts a WHERE a.refund_case_id=r.id)))
        FROM refund_cases r WHERE r.post_shipment_claim_id=c.id) AS refunds,
      (SELECT f.status FROM shipment_fulfillments f WHERE f.shipment_order_id=c.shipment_order_id) AS fulfillment
      FROM support_claims c ORDER BY c.created_at`)).rows;
    console.info(`W29_DB=${JSON.stringify(rows)}`);
  } else throw new Error('usage: qa-w28-review.ts seed|verify');
} finally { await pool.end(); }
