import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150034';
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
    // 배송지가 하나도 없는 두 번째 고객
    await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account`, [freshEmail, customer]);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, optionIds: fixture.optionIds }),
      { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, sellerA, fresh: freshEmail, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W34_ADDRESS_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const row = (await pool.query(`WITH me AS (SELECT account_id AS id FROM account_identities WHERE identifier=$1)
      SELECT (SELECT json_agg(json_build_object('label',label,'postal',postal_code,'line2',line2,'default',is_default,
          'deleted',deleted_at IS NOT NULL)
          ORDER BY created_at) FROM customer_addresses WHERE account_id=(SELECT id FROM me)) AS addresses,
        (SELECT json_object_agg(action,n) FROM (SELECT action,count(*)::int AS n FROM audit_events
          WHERE target_type='customer_address' AND actor_account_id=(SELECT id FROM me) GROUP BY action) a) AS audits,
        (SELECT count(*)::int FROM customer_addresses WHERE account_id<>(SELECT id FROM me)) AS others,
        (SELECT row_to_json(o) FROM (SELECT * FROM checkout_orders WHERE account_id=(SELECT id FROM me)) o) AS "order"`,
    [freshEmail])).rows[0];
    const order = row.order ?? {};
    row.order = Object.fromEntries(Object.entries(order).filter(([key]) =>
      /recipient|phone|postal|line1|line2|^status$/.test(key)));
    console.info(`W34_DB=${JSON.stringify(row)}`);
  } else throw new Error('usage: qa-w34-address.ts seed|verify');
} finally { await pool.end(); }
