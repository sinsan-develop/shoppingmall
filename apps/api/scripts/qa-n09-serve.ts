// 시험 전용: 가입·비밀번호 메일을 보내는 대신 격리 서버의 파일 우편함에 적으면서 API를 실행한다.
// setQaAuthSink는 mock 전달·개발 환경·루프백 주소가 아니면 거부한다.
import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { setQaAuthSink } from '../src/auth/delivery.js';

const { DATABASE_URL, QA_MAILBOX_PATH, QA_N09_DB_SYSTEM_ID } = process.env;
assert.ok(DATABASE_URL && QA_MAILBOX_PATH && QA_N09_DB_SYSTEM_ID, 'N09 isolated configuration required');
const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
try {
  const { name, id } = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.match(name, /^shoppingmall_n09_/); assert.equal(id, QA_N09_DB_SYSTEM_ID); assert.notEqual(id, '7622490131194466339');
} finally { await pool.end(); }
setQaAuthSink(async (message) => { await appendFile(QA_MAILBOX_PATH, `${JSON.stringify(message)}\n`, { mode: 0o600 }); });
await import('../src/main.js');
