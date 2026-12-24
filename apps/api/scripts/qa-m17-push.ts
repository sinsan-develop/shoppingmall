import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runQaCatalogFixture } from './qa-catalog-fixture.js';
import { qaNames } from './qa-fixture.js';

// 시험 전용: 빈 격리 DB에 상품과 구매자를 만들고, 구매자 한 명에게 배송지와 장바구니를 준다.
const runId = 'a0170017';
const databaseUrl = process.env.DATABASE_URL!;
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, 'shoppingmall');
  assert.equal(target.id, process.env.QA_M17_DB_SYSTEM_ID);
  assert.notEqual(target.id, '7622490131194466339');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 29);
  const password = randomBytes(24).toString('hex');
  await runQaCatalogFixture('seed', runId, databaseUrl, password);
  const customer = qaNames(runId).emails[0];
  const accountId = (await pool.query(`UPDATE account_identities SET verified_at=now()
    WHERE kind='email' AND identifier=$1 RETURNING account_id`, [customer])).rows[0].account_id;
  await pool.query(`INSERT INTO customer_cart_items(account_id,option_id,quantity)
    SELECT $1,o.id,1 FROM product_options o JOIN product_revisions r ON r.id=o.revision_id WHERE r.title=$2`,
  [accountId, `qa-${runId}-고추`]);
  await pool.query(`INSERT INTO customer_addresses(account_id,label,recipient_name,phone,postal_code,line1)
    VALUES ($1,'home','QA One','010-0000-0001','04524','1 Test-ro')`, [accountId]);
  await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, database: target.name }), { mode: 0o600, flag: 'wx' });
  await writeFile('/work/credential.json', JSON.stringify({ customer, password }), { mode: 0o600, flag: 'wx' });
  console.info('M17_PUSH_SEEDED');
} finally { await pool.end(); }
