import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150041';
const freshEmail = `qa+${runId}-fresh-customer@example.invalid`;
const databaseUrl = process.env.DATABASE_URL!;
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, `shoppingmall_s5_fulfillment_ui_${runId}`);
  assert.equal(target.id, process.env.S5_FULFILLMENT_UI_DB_SYSTEM_ID);
  assert.notEqual(target.id, '7622490131194466339');
  if (process.argv[2] === 'seed') {
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 28);
    const password = randomBytes(24).toString('hex');
    const fixture = await runFulfillmentUiFixture('seed', runId, databaseUrl, password, undefined, target.id);
    assert.ok(fixture && 'orderIds' in fixture);
    const [customer, seller, , , admin] = fixture.emails;
    // 주문이 없는 두 번째 고객
    await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account`, [freshEmail, customer]);
    const at = (index: number) => ({ orderId: fixture.orderIds[index], shipmentOrderId: fixture.shipmentIds[index],
      optionId: fixture.optionIds[index], productId: fixture.productIds[index] });
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, ready: at(0), shipped: at(2) }),
      { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, seller, admin, fresh: freshEmail, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W41_REVIEW_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const confirmations = (await pool.query('SELECT count(*)::int AS n FROM support_purchase_confirmations')).rows[0].n;
    const rows = (await pool.query(`SELECT r.status,r.version,r.rating,r.body,
      (SELECT count(*)::int FROM support_review_images i WHERE i.review_id=r.id) AS images,
      (SELECT json_agg(e.action||':'||e.actor_role ORDER BY e.event_seq)
        FROM support_review_events e WHERE e.review_id=r.id) AS events FROM support_reviews r`)).rows;
    console.info(`W41_DB=${JSON.stringify({ confirmations, rows }, null, 1)}`);
  } else throw new Error('usage: qa-w41-review.ts seed|verify');
} finally { await pool.end(); }
