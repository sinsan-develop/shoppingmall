import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

// 시험 전용: 빈 격리 DB에 상품 3개(옵션 이름이 모두 '기본')와 구매자 2명을 만든다.
const runId = 'a0150113';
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
    assert.ok(fixture && 'productIds' in fixture);
    const [customer, sellerA, sellerB, sellerC, admin] = fixture.emails;
    const other = customer.replace('customer', 'other-customer');
    await pool.query(`WITH made AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      role AS (INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM made)
      INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
      SELECT made.id,'email',$2,known.password_hash,now() FROM made,account_identities known WHERE known.identifier=$1`,
    [customer, other]);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, database: target.name,
      products: ['고추', '마늘', '고춧가루'].map((name, index) => ({ title: `qa-${runId}-fulfillment-${name}`,
        productId: fixture.productIds[index], optionId: fixture.optionIds[index] })) }), { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, other, sellers: [sellerA, sellerB, sellerC],
      admin, password }), { mode: 0o600, flag: 'wx' });
    console.info('M13_ENGAGEMENT_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const read = async (sql: string) => (await pool.query(sql)).rows;
    console.info(`M13_DB=${JSON.stringify({
      favorites: await read(`SELECT r.title FROM customer_favorites f JOIN product_revisions r ON r.product_id=f.product_id ORDER BY 1`),
      restocks: await read(`SELECT r.title,s.status,(s.cancelled_at IS NOT NULL) AS cancelled FROM restock_subscriptions s
        JOIN product_revisions r ON r.product_id=s.product_id ORDER BY s.requested_at`),
      audit: await read(`SELECT action,count(*)::int AS n FROM audit_events WHERE action LIKE 'customer.%' GROUP BY 1 ORDER BY 1`),
      jobs: await read('SELECT kind,status,count(*)::int AS n FROM notification_jobs GROUP BY 1,2'),
    }, null, 1)}`);
  } else throw new Error('usage: qa-m13-engagement.ts seed|verify');
} finally { await pool.end(); }
