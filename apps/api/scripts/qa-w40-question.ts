import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150040';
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
    assert.ok(fixture && 'productIds' in fixture);
    const [customer, sellerA, sellerB, , admin] = fixture.emails;
    // 문의도 주문도 없는 두 번째 고객
    await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account`, [freshEmail, customer]);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, productIds: fixture.productIds }),
      { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, sellerA, sellerB, admin, fresh: freshEmail, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W40_QUESTION_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const rows = (await pool.query(`SELECT i.identifier AS who,left(q.body,40) AS question,length(q.body) AS length,q.status,
        (SELECT json_agg(json_build_object('answer',m.body,'events',(SELECT json_agg(e.action||':'||e.actor_role ORDER BY e.event_seq)
          FROM support_question_message_events e WHERE e.message_id=m.id)) ORDER BY m.message_seq)
          FROM support_question_messages m WHERE m.question_id=q.id) AS answers
      FROM support_questions q JOIN account_identities i ON i.account_id=q.customer_account_id ORDER BY q.created_at`)).rows;
    console.info(`W40_DB=${JSON.stringify(rows, null, 1)}`);
  } else throw new Error('usage: qa-w40-question.ts seed|verify');
} finally { await pool.end(); }
