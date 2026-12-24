import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { AuthRepository } from '../src/auth/repository.js';
import { assertPgMockBootConfig, signPgMockManifest, type PgMockManifest } from '../src/payments/pg-mock-gate.js';
import { runQaCatalogFixture } from './qa-catalog-fixture.js';
import { qaNames } from './qa-fixture.js';

/** 상품 시드는 이름이 shoppingmall인 DB에서만 되므로, 빈 격리 DB를 그 이름으로 시드한 뒤 실행 전용 이름으로 바꾼다. */
async function seedCatalogFirst(env: Record<string, string | undefined>) {
  const url = new URL(env.DATABASE_URL!); url.pathname = '/shoppingmall';
  const pool = new Pool({ connectionString: url.href, max: 1 });
  try {
    const { id } = (await pool.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0];
    assert.equal(id, env.QA_PG_MOCK_DB_SYSTEM_ID); assert.notEqual(id, '7622490131194466339');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
  } finally { await pool.end(); }
  await runQaCatalogFixture('seed', env.QA_PG_MOCK_RUN_ID!, url.href, env.QA_PG_MOCK_PASSWORD);
  console.info('M18_CATALOG_SEEDED');
}

// 시험 전용: 가상 고객 둘을 준비하고, PG 모의 결제가 허용할 고객과 상품을 서명해 적는다.
export async function seedPgMockQa(env: Record<string, string | undefined>) {
  assert.equal(assertPgMockBootConfig(env), 'mock');
  const runId = env.QA_PG_MOCK_RUN_ID!; const databaseUrl = env.DATABASE_URL!;
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    const target = (await pool.query(
      'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
    assert.equal(target.name, env.QA_PG_MOCK_DB_NAME);
    assert.equal(target.id, env.QA_PG_MOCK_DB_SYSTEM_ID);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 5);
    const password = env.QA_PG_MOCK_PASSWORD!;
    const emails = { customerA: qaNames(runId).emails[0], customerB: `qa+${runId}-pg-b@example.invalid` };
    await new AuthRepository(pool).createCustomerAccount(emails.customerB, password);
    const accounts = { customerA: '', customerB: '' };
    for (const name of ['customerA', 'customerB'] as const) {
      accounts[name] = (await pool.query(`UPDATE account_identities SET verified_at=now()
        WHERE kind='email' AND identifier=$1 RETURNING account_id`, [emails[name]])).rows[0].account_id;
      await pool.query(`INSERT INTO customer_addresses(account_id,label,recipient_name,phone,postal_code,line1)
        VALUES ($1,'home','QA One','010-0000-0001','04524','1 Test-ro')`, [accounts[name]]);
    }
    const product = (await pool.query(`SELECT r.product_id AS id,o.id AS "optionId" FROM product_options o
      JOIN product_revisions r ON r.id=o.revision_id WHERE r.title=$1`, [`qa-${runId}-고추`])).rows[0];
    await pool.query('UPDATE inventory_levels SET on_hand_quantity=100,sellable_quantity=100 WHERE option_id=$1', [product.optionId]);
    const manifest: PgMockManifest = { version: 1, runId, dbName: target.name, systemId: target.id, nonce: randomUUID(),
      accounts, productIds: [product.id] };
    await writeFile(env.QA_PG_MOCK_MANIFEST_PATH!,
      JSON.stringify({ ...manifest, hmac: signPgMockManifest(manifest, env.QA_PG_MOCK_MANIFEST_KEY!) }), { mode: 0o600, flag: 'wx' });
    return { emails, password, accounts, optionId: product.optionId as string };
  } finally { await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'catalog') { await seedCatalogFirst(process.env); process.exit(0); }
  const { emails, password, accounts, optionId } = await seedPgMockQa(process.env);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try { await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)', [accounts.customerA, optionId]); }
  finally { await pool.end(); }
  await writeFile(process.env.QA_PG_MOCK_CREDENTIAL_PATH!, JSON.stringify({ emails, password, optionId }), { mode: 0o600, flag: 'wx' });
  console.info('M18_PG_SEEDED');
}
