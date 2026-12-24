import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150036';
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
    const [customer, sellerA] = fixture.emails;
    const admin = fixture.emails.find((email) => email.includes('admin'));
    assert.ok(admin);
    // 주문이 없는 두 번째 고객
    await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account`, [freshEmail, customer]);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, orderIds: fixture.orderIds }),
      { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, sellerA, admin, fresh: freshEmail, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W36_DELETION_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const row = (await pool.query(`SELECT
        (SELECT json_agg(json_build_object('who',i.identifier,'status',r.status,'reviewed',r.reviewed_at) ORDER BY i.identifier)
          FROM account_deletion_requests r JOIN account_identities i ON i.account_id=r.account_id) AS requests,
        (SELECT count(*)::int FROM audit_events WHERE action='customer.deletion_request') AS audits,
        (SELECT count(*)::int FROM accounts) AS accounts,
        (SELECT count(*)::int FROM accounts WHERE disabled_at IS NOT NULL) AS disabled,
        (SELECT json_object_agg(status,n) FROM (SELECT status,count(*)::int AS n FROM checkout_orders GROUP BY status) o) AS orders`)).rows[0];
    console.info(`W36_DB=${JSON.stringify(row)}`);
  } else throw new Error('usage: qa-w36-deletion.ts seed|verify');
} finally { await pool.end(); }
