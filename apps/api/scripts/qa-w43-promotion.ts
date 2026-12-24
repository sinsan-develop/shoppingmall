import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150043';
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
    // 한도를 먼저 써 버릴 두 번째 고객
    const freshId = (await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account RETURNING account_id AS id`,
    [freshEmail, customer])).rows[0].id;
    const freshAddressId = (await pool.query(`INSERT INTO customer_addresses
      (account_id,label,recipient_name,phone,postal_code,line1,line2)
      VALUES ($1,'QA','가상고객2','01000000001','12345','서울시 가상구 테스트로 2','') RETURNING id`, [freshId])).rows[0].id;
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, customerId: fixture.accountIds[0],
      freshId, freshAddressId, sellerA: fixture.sellerIds[0], options: { chili: fixture.optionIds[0],
        garlic: fixture.optionIds[1], powder: fixture.optionIds[2] } }), { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, seller, admin, fresh: freshEmail, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W43_PROMOTION_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const uses = (await pool.query(`SELECT c.title,u.status,u.shipment_key IS NOT NULL AS shipping,g.source,
      i.identifier=$1 AS fresh FROM promotion_uses u JOIN promotion_campaigns c ON c.id=u.campaign_id
      JOIN promotion_grants g ON g.id=u.grant_id JOIN account_identities i ON i.account_id=u.account_id
      ORDER BY c.title,u.shipment_key`, [freshEmail])).rows;
    const orders = (await pool.query(`SELECT to_jsonb(o)-'request_fingerprint'-'idempotency_key'-'address_snapshot' AS o
      FROM checkout_orders o WHERE status='PENDING_PAYMENT'`)).rows.length;
    console.info(`W43_DB=${JSON.stringify({ orders, uses }, null, 1)}`);
  } else throw new Error('usage: qa-w43-promotion.ts seed|verify');
} finally { await pool.end(); }
