import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.ts';
import { DatabaseService } from '../src/db/service.ts';

// 처리되지 않은 연결 오류는 API 프로세스를 끝낸다. 시험에서는 그 오류가 시험 실패로 나타난다.
test('the API keeps serving after PostgreSQL drops an idle and a busy connection', {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const admin = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const logged = mock.method(console, 'error', () => {});
  const app = await createApp();
  // 기다리는 일에 한도를 두어, 연결 정리가 안 되면 멈추지 않고 실패한다
  // events.once는 'error'도 받아 버려 확인하려는 문제를 가리므로 쓰지 않는다
  const within = (emitter, name) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No ${name} event`)), 5000);
    emitter.once(name, () => { clearTimeout(timer); resolve(); });
  });
  const held = new Set();
  try {
    await app.listen(0, '127.0.0.1');
    const ready = async () => (await fetch(`${await app.getUrl()}/ready`)).status;
    const pool = app.get(DatabaseService).getPool();
    const drop = async (pid) => assert.equal((await admin.query(
      'SELECT pg_terminate_backend($1) AS ok', [pid])).rows[0].ok, true);

    let client = await pool.connect();
    let pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    client.release();
    let gone = within(pool, 'remove');
    await drop(pid);
    await gone;
    assert.equal(await ready(), 200);

    client = await pool.connect();
    held.add(client);
    pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await client.query('BEGIN');
    const ended = within(client, 'end');
    const waiting = assert.rejects(client.query('SELECT pg_sleep(30)'), { code: '57P01' });
    await drop(pid);
    await waiting;
    await ended;
    await assert.rejects(client.query('ROLLBACK'));
    held.delete(client);
    client.release();
    assert.equal(pool.totalCount, pool.idleCount);
    assert.equal(await ready(), 200);

    // 트랜잭션 시작 중 끊기면 Drizzle은 연결을 돌려주지 않는다. 최대 연결 수만큼 끊겨도 자리가 남아야 한다
    for (let lost = 0; lost < pool.options.max; lost += 1) {
      client = await pool.connect();
      held.add(client);
      pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const closed = within(client, 'end');
      await drop(pid);
      await closed;
    }
    assert.equal(pool.totalCount, 0);
    assert.equal(await ready(), 200);

    // 끊김마다 한 번만 남기고, 접속 정보가 담길 수 있는 원문은 남기지 않는다
    const lines = logged.mock.calls.map(({ arguments: args }) => args.join(' '));
    assert.equal(lines.length, 2 + pool.options.max);
    for (const line of lines) assert.match(line, /^Database connection lost( \([A-Z0-9_]+\))?$/);
  } finally {
    logged.mock.restore();
    // 남은 연결이 있으면 app.close()가 끝나지 않는다
    for (const left of held) left.release(true);
    await app.close();
    await admin.end();
  }
});
