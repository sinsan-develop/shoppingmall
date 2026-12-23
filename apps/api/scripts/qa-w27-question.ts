import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { qaNames } from './qa-fixture.js';
import { runQaPublicFixture } from './qa-public-fixture.js';

const runId = 'a0150027';
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, 'shoppingmall_qa_20261010_2');
  assert.equal(target.id, process.env.QA_ROLE_MATRIX_DB_SYSTEM_ID);
  assert.notEqual(target.id, '7622490131194466339');
  if (process.argv[2] === 'seed') {
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 28);
    const password = randomBytes(24).toString('hex');
    const fixture = await runQaPublicFixture('seed', runId, process.env.DATABASE_URL!, password, 1, false);
    assert.ok(fixture && 'productId' in fixture);
    const { emails } = qaNames(runId);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id,
      productId: fixture.productId }), { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer: emails[0], seller: emails[1],
      admin: emails[4], password }), { mode: 0o600, flag: 'wx' });
    console.info('W27_QUESTION_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const rows = (await pool.query(`SELECT q.body AS question,q.status,m.body AS answer,
      (SELECT json_agg(e.action||':'||e.actor_role ORDER BY e.event_seq)
        FROM support_question_message_events e WHERE e.message_id=m.id) AS events
      FROM support_questions q LEFT JOIN support_question_messages m ON m.question_id=q.id
      ORDER BY q.created_at,m.message_seq`)).rows;
    console.info(`W27_DB=${JSON.stringify(rows)}`);
  } else throw new Error('usage: qa-w27-question.ts seed|verify');
} finally { await pool.end(); }
