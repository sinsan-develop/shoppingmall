import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { Pool } from 'pg';
import { AuthRepository } from '../src/auth/repository.ts';
import { resolvePushConfig, sealPushToken } from '../src/notifications/push-config.ts';
import { processPushTick } from '../src/notifications/push-worker.ts';

const skip = !process.env.DATABASE_URL;
const [low, high] = ['1', 'f'].map((digit) => () => digit + randomUUID().slice(1));

/** 한 고객의 기기 두 대. 번호가 큰 기기를 먼저 저장해 저장 순서와 번호 순서를 다르게 한다. */
async function withDevices(run) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 6 });
  let answer; let accountId; const key = randomBytes(32);
  const provider = createServer((request, response) => {
    let text = ''; request.on('data', (part) => { text += part; });
    request.on('end', async () => {
      const body = await answer(JSON.parse(text));
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => { provider.listen(0, '127.0.0.1', resolve); });
  const config = resolvePushConfig({ PUSH_MODE: 'expo', PUSH_TOKEN_ENCRYPTION_KEY: key.toString('base64'),
    PUSH_ACCESS_TOKEN: 'test-only-access', APP_ENV: 'development',
    PUSH_API_ORIGIN: `http://127.0.0.1:${provider.address().port}` });
  try {
    accountId = await new AuthRepository(pool).createCustomerAccount(`qa+${randomUUID()}@example.invalid`,
      'test-only-password-12345');
    await pool.query('INSERT INTO notification_preferences(account_id,push) VALUES ($1,true)', [accountId]);
    const devices = { high: high(), low: low() };
    for (const id of [devices.high, devices.low]) {
      const token = `ExponentPushToken[${randomBytes(16).toString('hex')}]`;
      const sessionId = (await pool.query(`INSERT INTO auth_sessions(token_hash,account_id,role,expires_at)
        VALUES ($1,$2,'customer',now()+interval '1 hour') RETURNING id`,
      [randomBytes(32).toString('hex'), accountId])).rows[0].id;
      await pool.query(`INSERT INTO push_devices
        (id,account_id,session_id,installation_id,provider,platform,token_hash,token_ciphertext)
        VALUES ($1,$2,$3,$4,'expo','android',$5,$6)`, [id, accountId, sessionId, randomUUID(),
        createHash('sha256').update(token).digest('hex'), sealPushToken(key, accountId, token)]);
    }
    const queue = async () => {
      const source = randomUUID();
      return (await pool.query(`INSERT INTO notification_jobs(account_id,kind,source_event_id,channel,dedupe_key,available_at)
        VALUES ($1,'order_submitted',$2,'push',$3,'2000-01-01') RETURNING id`,
      [accountId, source, `order_submitted:${source}:push`])).rows[0].id;
    };
    await run({ pool, accountId, devices, queue, respond: (next) => { answer = next; },
      tick: () => processPushTick(pool, config, new Date(), { sourceValid: async () => true }),
      statuses: async () => Object.fromEntries((await pool.query('SELECT id,status FROM push_devices WHERE account_id=$1',
        [accountId])).rows.map((row) => [row.id === devices.low ? 'low' : 'high', row.status])) });
  } finally {
    if (accountId) for (const statement of [
      'DELETE FROM push_deliveries WHERE job_id IN (SELECT id FROM notification_jobs WHERE account_id=$1)',
      'DELETE FROM notification_attempts WHERE job_id IN (SELECT id FROM notification_jobs WHERE account_id=$1)',
      ...['notification_jobs', 'push_devices', 'notification_preferences', 'auth_sessions', 'account_roles',
        'account_identities'].map((table) => `DELETE FROM ${table} WHERE account_id=$1`),
      'DELETE FROM accounts WHERE id=$1']) await pool.query(statement, [accountId]);
    provider.closeAllConnections();
    await new Promise((resolve) => { provider.close(resolve); });
    await pool.end();
  }
}

/** 기기 재등록처럼 번호 순서로 두 기기를 잠근다. 맞물리면 작업이 아니라 이쪽이 40P01로 끝난다. */
async function registration(pool, devices) {
  const client = await pool.connect();
  const lock = (id) => client.query('SELECT id FROM push_devices WHERE id=$1 FOR UPDATE', [id]);
  await client.query("SET deadlock_timeout='100ms'");
  await client.query('BEGIN');
  const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await lock(devices.low);
  return {
    blocks: async () => (await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
      WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked`, [pid])).rows[0].blocked,
    finish: async () => { await lock(devices.high); await client.query('COMMIT'); },
    close: async () => { await client.query('ROLLBACK'); await client.query('RESET deadlock_timeout'); client.release(); },
  };
}

async function untilBlockedOr(other, running) {
  let settled = false;
  running.then(() => { settled = true; }, () => { settled = true; });
  for (let i = 0; i < 200 && !settled; i++) {
    if (await other.blocks()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

test('ending signed-out devices does not wait for a phone that is registering again', { skip },
  () => withDevices(async ({ pool, accountId, devices, tick, statuses }) => {
    await pool.query('UPDATE auth_sessions SET revoked_at=now() WHERE account_id=$1', [accountId]);
    const other = await registration(pool, devices);
    try {
      const running = tick();
      running.catch(() => {});
      assert.equal(await untilBlockedOr(other, running), false);
      await running;
      assert.deepEqual(await statuses(), { high: 'disabled', low: 'active' });
      await other.finish();
    } finally { await other.close(); }
    await tick();
    assert.deepEqual(await statuses(), { high: 'disabled', low: 'disabled' });
  }));

test('preparing a notice takes the devices in the same order as a registration', { skip },
  () => withDevices(async ({ pool, devices, queue, respond, tick }) => {
    respond((messages) => ({ data: messages.map(() => ({ status: 'ok', id: randomUUID() })) }));
    const jobId = await queue();
    const other = await registration(pool, devices);
    let running;
    try {
      running = tick();
      running.catch(() => {});
      assert.equal(await untilBlockedOr(other, running), true);
      await other.finish();
    } finally { await other.close(); }
    await running;
    assert.equal((await pool.query('SELECT status FROM notification_jobs WHERE id=$1', [jobId])).rows[0].status, 'SENT');
  }));

test('disabling unregistered devices takes them in the same order as a registration', { skip },
  () => withDevices(async ({ pool, devices, queue, respond, tick, statuses }) => {
    const jobId = await queue();
    // 발송 순서는 발송 기록 번호를 따르므로 번호가 큰 기기의 응답이 먼저 온다
    for (const [id, deviceId] of [[low(), devices.high], [high(), devices.low]])
      await pool.query('INSERT INTO push_deliveries(id,job_id,device_id) VALUES ($1,$2,$3)', [id, jobId, deviceId]);
    let other;
    respond(async (messages) => {
      other = await registration(pool, devices);
      return { data: messages.map(() => ({ status: 'error', details: { error: 'DeviceNotRegistered' } })) };
    });
    const running = tick();
    running.catch(() => {});
    try {
      for (let i = 0; i < 200 && !other; i++) await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(await untilBlockedOr(other, running), true);
      await other.finish();
    } finally { await other?.close(); }
    await running;
    assert.deepEqual(await statuses(), { high: 'disabled', low: 'disabled' });
  }));
