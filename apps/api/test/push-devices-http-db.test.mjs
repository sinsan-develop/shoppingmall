import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.ts';
import { AuthRepository } from '../src/auth/repository.ts';
import { resolveNotificationChannels } from '../src/notifications/channel-source.ts';
import { openPushToken, resolvePushConfig } from '../src/notifications/push-config.ts';
import { processPushTick } from '../src/notifications/push-worker.ts';

const origin = 'http://127.0.0.1:9091';
const password = 'test-only-password-12345';
const newToken = () => `ExponentPushToken[${randomBytes(16).toString('hex')}]`;

test('customers manage own push devices and only live consented devices receive notices', {
  skip: !process.env.DATABASE_URL,
}, async (t) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const auth = new AuthRepository(pool);
  const accounts = [];
  const key = randomBytes(32).toString('base64');
  const saved = process.env.PUSH_TOKEN_ENCRYPTION_KEY;
  process.env.PUSH_TOKEN_ENCRYPTION_KEY = key;
  // 실제 공급자 대신 요청을 기록하고 정해 둔 답을 주는 루프백 서버
  const calls = []; let answer;
  const provider = createServer((request, response) => {
    let text = ''; request.on('data', (part) => { text += part; });
    request.on('end', () => {
      const call = { url: request.url, authorization: request.headers.authorization, body: JSON.parse(text) };
      calls.push(call);
      const { status = 200, body } = answer(call);
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? {}));
    });
  });
  await new Promise((resolve) => { provider.listen(0, '127.0.0.1', resolve); });
  const config = resolvePushConfig({ PUSH_MODE: 'expo', PUSH_TOKEN_ENCRYPTION_KEY: key, PUSH_ACCESS_TOKEN: 'test-only-access',
    APP_ENV: 'development', PUSH_API_ORIGIN: `http://127.0.0.1:${provider.address().port}` });
  let app;
  try {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    const customer = async () => {
      const email = `qa+${randomUUID()}@example.invalid`;
      const accountId = await auth.createCustomerAccount(email, password);
      accounts.push(accountId);
      await pool.query('UPDATE account_identities SET verified_at=now() WHERE account_id=$1', [accountId]);
      const signIn = async () => {
        const login = await fetch(`${base}/auth/login`, { method: 'POST',
          headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const send = (method, path = '/customer/push-devices', body = undefined, headers = {}) => fetch(`${base}${path}`, {
          method, headers: { cookie, origin, 'content-type': 'application/json', ...headers },
          body: body === undefined ? undefined : JSON.stringify(body) });
        return { accountId, send, logout: () => send('POST', '/auth/logout'),
          list: async () => (await (await send('GET')).json()).devices };
      };
      return { accountId, signIn };
    };
    const device = (change = {}) => ({ provider: 'expo', platform: 'android', installationId: randomUUID(), token: newToken(), ...change });
    const register = (session, input) => session.send('POST', undefined, input);
    const reasons = async (accountId) => (await pool.query(`SELECT disabled_reason FROM push_devices
      WHERE account_id=$1 AND status='disabled' ORDER BY disabled_at,id`, [accountId])).rows.map((row) => row.disabled_reason);
    const mine = await customer(); const other = await customer();
    const phone = device();
    let session = await mine.signIn(); const stranger = await other.signIn();

    await t.test('registration returns no token and stores it only encrypted', async () => {
      const response = await register(session, phone);
      assert.equal(response.status, 201);
      const text = await response.text();
      assert.ok(!text.includes(phone.token) && !text.includes(phone.installationId));
      const listed = await (await session.send('GET')).json();
      assert.equal(listed.available, true);
      assert.deepEqual(listed.devices.map((item) => Object.keys(item).sort()), [['current', 'id', 'platform', 'provider', 'registeredAt']]);
      assert.equal(listed.devices[0].current, true);
      const row = (await pool.query('SELECT * FROM push_devices WHERE account_id=$1', [mine.accountId])).rows[0];
      assert.ok(!JSON.stringify(row).includes(phone.token));
      assert.equal(openPushToken(config.key, mine.accountId, row.token_ciphertext), phone.token);
    });

    await t.test('repeating the same registration keeps one device, also at the same time', async () => {
      const [first] = await session.list();
      const answers = await Promise.all([register(session, phone), register(session, phone)]);
      assert.deepEqual(answers.map((item) => item.status), [201, 201]);
      assert.deepEqual((await session.list()).map((item) => item.id), [first.id]);
      assert.deepEqual(await reasons(mine.accountId), []);
    });

    await t.test('a changed token replaces the old one of the same installation', async () => {
      phone.token = newToken();
      assert.equal((await register(session, phone)).status, 201);
      assert.equal((await session.list()).length, 1);
      assert.deepEqual(await reasons(mine.accountId), ['REPLACED']);
    });

    await t.test('another account cannot take a live token, nor see or remove the device', async () => {
      assert.equal((await register(stranger, { ...phone, installationId: randomUUID() })).status, 409);
      const [own] = await session.list();
      assert.deepEqual(await stranger.list(), []);
      assert.equal((await stranger.send('DELETE', `/customer/push-devices/${own.id}`)).status, 404);
      assert.equal((await session.list()).length, 1);
    });

    await t.test('bad input, origin, session and role are refused', async () => {
      for (const change of [{ provider: 'fcm' }, { platform: 'ios' }, { installationId: 'x' }, { token: 'x' }, { token: undefined }, { accountId: other.accountId }])
        assert.equal((await register(session, device(change))).status, 400, JSON.stringify(change));
      const [own] = await session.list();
      for (const [method, path, body] of [['POST', undefined, device()], ['DELETE', `/customer/push-devices/${own.id}`]]) {
        assert.equal((await session.send(method, path, body, { origin: 'https://untrusted.invalid' })).status, 403);
        assert.equal((await session.send(method, path, body, { cookie: '' })).status, 401);
      }
      assert.equal((await session.send('GET', undefined, undefined, { cookie: '' })).status, 401);
      assert.equal((await session.send('DELETE', '/customer/push-devices/not-a-uuid')).status, 400);
    });

    await t.test('without a server key registration is unavailable but status and removal still work', async () => {
      delete process.env.PUSH_TOKEN_ENCRYPTION_KEY;
      try {
        assert.equal((await register(session, device())).status, 503);
        const listed = await (await session.send('GET')).json();
        assert.equal(listed.available, false); assert.equal(listed.devices.length, 1);
      } finally { process.env.PUSH_TOKEN_ENCRYPTION_KEY = key; }
    });

    await t.test('removal is own, repeatable and erases the stored token', async () => {
      const [own] = await session.list();
      assert.equal((await session.send('DELETE', `/customer/push-devices/${own.id}`)).status, 200);
      assert.equal((await session.send('DELETE', `/customer/push-devices/${own.id}`)).status, 200);
      assert.deepEqual(await session.list(), []);
      assert.deepEqual(await reasons(mine.accountId), ['REPLACED', 'CUSTOMER']);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM push_devices WHERE account_id=$1 AND token_ciphertext IS NOT NULL', [mine.accountId])).rows[0].n, 0);
      assert.equal((await register(stranger, { ...phone, installationId: randomUUID() })).status, 201);
    });

    await t.test('logout frees the phone for the next account and needs a new registration', async () => {
      await stranger.logout();
      assert.equal((await register(session, phone)).status, 201);
      assert.deepEqual(await reasons(other.accountId), ['SESSION_ENDED']);
      await session.logout();
      session = await mine.signIn();
      assert.deepEqual(await session.list(), []);
      assert.equal((await register(session, phone)).status, 201);
      const [own] = await session.list(); assert.equal(own.current, true);
    });

    const eligible = async () => {
      const client = await pool.connect();
      try { return (await resolveNotificationChannels(client, mine.accountId)).push; } finally { client.release(); }
    };
    const consent = (push) => session.send('PUT', '/customer/preferences', { marketingEmail: false, marketingSms: false, push });
    // 푸시 이외 원본 사건 판정은 기존 시험이 다룬다. 여기서는 push job을 직접 넣고 판정만 바꾼다.
    const orderEvent = async () => {
      const source = randomUUID();
      await pool.query(`INSERT INTO notification_jobs(account_id,kind,source_event_id,channel,dedupe_key,available_at)
        VALUES($1,'order_submitted',$2,'push',$3,'2000-01-01')`, [mine.accountId, source, `order_submitted:${source}:push`]);
      return source;
    };
    const job = async (source) => (await pool.query(`SELECT j.id,j.status,j.attempts_completed AS attempts,
      (SELECT array_agg(a.error_code ORDER BY a.attempt_no) FROM notification_attempts a WHERE a.job_id=j.id) AS codes
      FROM notification_jobs j WHERE source_event_id=$1`, [source])).rows[0];
    const deliveries = async (id) => (await pool.query(`SELECT status,error_code AS code FROM push_deliveries
      WHERE job_id=$1 ORDER BY status,error_code`, [id])).rows;
    let clock = Date.now(); const later = (ms) => new Date(clock += ms);
    const tick = (at = new Date(clock), sourceValid = async () => true) => processPushTick(pool, config, at, { sourceValid });

    await t.test('queueing needs both consent and a live registered device', async () => {
      assert.equal(await eligible(), false);
      assert.equal((await consent(true)).status, 200);
      assert.equal(await eligible(), true);
      await pool.query("UPDATE auth_sessions SET expires_at=now()-interval '1 second' WHERE account_id=$1 AND revoked_at IS NULL", [mine.accountId]);
      assert.equal(await eligible(), false);
      session = await mine.signIn();
      assert.equal(await eligible(), false);
      assert.equal((await register(session, phone)).status, 201);
      assert.equal(await eligible(), true);
    });

    await t.test('a notice reaches each live device once and records the ticket and receipt', async () => {
      const second = await mine.signIn(); const tablet = device();
      assert.equal((await register(second, tablet)).status, 201);
      answer = ({ body }) => ({ body: { data: body.map((_, index) => ({ status: 'ok', id: `ok-${calls.length}-${index}` })) } });
      const source = await orderEvent(); calls.length = 0;
      await tick();
      const sent = await job(source);
      assert.equal(sent.status, 'SENT');
      assert.equal(calls.length, 1); assert.equal(calls[0].authorization, 'Bearer test-only-access');
      assert.deepEqual(calls[0].body.map((item) => item.to).sort(), [phone.token, tablet.token].sort());
      assert.deepEqual((await deliveries(sent.id)).map((item) => item.status), ['TICKETED', 'TICKETED']);
      calls.length = 0; await tick(later(60_000)); assert.equal(calls.length, 0);
      answer = ({ body }) => ({ body: { data: { [body.ids[0]]: { status: 'ok' }, [body.ids[1]]: { status: 'error', details: { error: 'DeviceNotRegistered' } } } } });
      await tick(later(15 * 60_000));
      assert.equal(calls.length, 1); assert.match(calls[0].url, /getReceipts$/);
      assert.deepEqual(await deliveries(sent.id), [{ status: 'FAILED', code: 'DEVICE_NOT_REGISTERED' }, { status: 'RECEIPT_OK', code: null }]);
      assert.equal((await session.list()).length, 1);
      assert.ok((await reasons(mine.accountId)).includes('DEVICE_NOT_REGISTERED'));
      const live = (await session.list())[0].current ? session : second;
      session = live; phone.token = live === second ? tablet.token : phone.token;
    });

    await t.test('a retry skips devices that already have a ticket', async () => {
      const second = await mine.signIn(); const tablet = device();
      assert.equal((await register(second, tablet)).status, 201);
      answer = ({ body }) => ({ body: { data: body.map((item) => (item.to === tablet.token
        ? { status: 'error', details: { error: 'MessageRateExceeded' } } : { status: 'ok', id: `part-${calls.length}` })) } });
      const source = await orderEvent(); calls.length = 0; await tick();
      assert.equal((await job(source)).status, 'QUEUED');
      answer = ({ body }) => ({ body: { data: body.map(() => ({ status: 'ok', id: `rest-${calls.length}` })) } });
      calls.length = 0; await tick(later(60_000));
      assert.deepEqual(calls[0].body.map((item) => item.to), [tablet.token]);
      assert.equal((await job(source)).status, 'SENT');
      await second.logout();
    });

    await t.test('an outage is retried three times, then closed without a pending delivery', async () => {
      answer = () => ({ status: 503 });
      const source = await orderEvent(); calls.length = 0;
      await tick(); await tick(later(60_000)); await tick(later(300_000)); await tick(later(300_000));
      const failed = await job(source);
      assert.deepEqual([failed.status, failed.attempts, failed.codes], ['FAILED', 3, Array(3).fill('PUSH_UNAVAILABLE')]);
      assert.equal(calls.filter((call) => call.url.endsWith('/send')).length, 3);
      assert.deepEqual(await deliveries(failed.id), [{ status: 'FAILED', code: 'PUSH_RETRY_EXHAUSTED' }]);
    });

    await t.test('consent, session and source are checked again just before sending', async () => {
      answer = () => { throw new Error('must not send'); };
      calls.length = 0;
      assert.equal((await consent(false)).status, 200);
      let source = await orderEvent(); await tick();
      assert.deepEqual((await job(source)).codes, ['PUSH_CONSENT_OFF']);
      assert.equal((await consent(true)).status, 200);
      source = await orderEvent(); await tick(undefined, async () => false);
      assert.deepEqual((await job(source)).codes, ['SOURCE_EVENT_INVALID']);
      source = await orderEvent(); await session.logout(); await tick();
      assert.deepEqual((await job(source)).codes, ['PUSH_NO_DEVICE']);
      assert.equal((await job(source)).status, 'FAILED');
      assert.equal(calls.length, 0);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM push_devices WHERE account_id=$1 AND status='active'", [mine.accountId])).rows[0].n, 0);
    });

    await t.test('two workers never send the same notice twice', async () => {
      session = await mine.signIn(); assert.equal((await register(session, phone)).status, 201);
      answer = ({ body }) => ({ body: { data: body.map(() => ({ status: 'ok', id: `race-${calls.length}` })) } });
      const source = await orderEvent(); calls.length = 0;
      await Promise.all([tick(), tick()]);
      assert.equal(calls.length, 1); assert.equal((await job(source)).status, 'SENT');
      answer = () => ({ body: { data: {} } });
      const { id } = await job(source);
      await tick(later(15 * 60_000)); assert.deepEqual(await deliveries(id), [{ status: 'TICKETED', code: null }]);
      await tick(later(25 * 3600_000)); assert.deepEqual(await deliveries(id), [{ status: 'UNKNOWN', code: 'RECEIPT_EXPIRED' }]);
    });

    await t.test('a sent notice is recorded even when the ticket repeats or the database drops briefly', async () => {
      const second = await mine.signIn(); assert.equal((await register(second, device())).status, 201);
      answer = ({ body }) => ({ body: { data: body.map(() => ({ status: 'ok', id: 'same-ticket' })) } });
      let source = await orderEvent(); calls.length = 0; await tick();
      assert.equal(calls.length, 1); assert.equal((await job(source)).status, 'SENT');
      let drops = 0;
      const flaky = { connect: async () => { if (drops > 0) { drops -= 1; throw new Error('connection timeout'); } return pool.connect(); } };
      answer = ({ body }) => { drops = 2; return { body: { data: body.map((_, index) => ({ status: 'ok', id: `drop-${index}` })) } }; };
      source = await orderEvent(); calls.length = 0;
      await processPushTick(flaky, config, new Date(clock), { sourceValid: async () => true });
      assert.equal(calls.length, 1); assert.equal((await job(source)).status, 'SENT');
      await second.logout();
    });

    await t.test('a token sealed with another key fails alone', async () => {
      const second = await mine.signIn(); const tablet = device();
      assert.equal((await register(second, tablet)).status, 201);
      await pool.query("UPDATE push_devices SET token_ciphertext='v1.AAAA.AAAA.AAAA' WHERE id=$1",
        [(await second.list()).find((item) => item.current).id]);
      answer = ({ body }) => ({ body: { data: body.map(() => ({ status: 'ok', id: `key-${calls.length}` })) } });
      const source = await orderEvent(); calls.length = 0; await tick();
      assert.deepEqual(calls[0].body.map((item) => item.to), [phone.token]);
      const sent = await job(source); assert.equal(sent.status, 'SENT');
      assert.deepEqual(await deliveries(sent.id), [{ status: 'FAILED', code: 'PUSH_TOKEN_UNREADABLE' }, { status: 'TICKETED', code: null }]);
    });

    await t.test('email jobs are left alone and audits hold no token', async () => {
      const id = (await pool.query(`INSERT INTO notification_jobs(account_id,kind,source_event_id,channel,dedupe_key,available_at)
        VALUES($1,'order_submitted',$2,'email',$3,'2000-01-01') RETURNING id`, [mine.accountId, randomUUID(), randomUUID()])).rows[0].id;
      await tick();
      assert.equal((await pool.query('SELECT status FROM notification_jobs WHERE id=$1', [id])).rows[0].status, 'QUEUED');
      const audit = (await pool.query(`SELECT action,details::text AS details FROM audit_events WHERE actor_account_id=$1
        AND action LIKE 'customer.push_device%'`, [mine.accountId])).rows;
      assert.ok(audit.some((row) => row.action === 'customer.push_device_add') && audit.some((row) => row.action === 'customer.push_device_remove'));
      assert.ok(!JSON.stringify(audit).includes('PushToken'));
    });
  } finally {
    if (saved === undefined) delete process.env.PUSH_TOKEN_ENCRYPTION_KEY; else process.env.PUSH_TOKEN_ENCRYPTION_KEY = saved;
    if (app) await app.close();
    await new Promise((resolve) => { provider.close(resolve); provider.closeAllConnections(); });
    for (const accountId of accounts) {
      await pool.query('DELETE FROM push_deliveries WHERE device_id IN (SELECT id FROM push_devices WHERE account_id=$1)', [accountId]);
      await pool.query('DELETE FROM notification_attempts WHERE job_id IN (SELECT id FROM notification_jobs WHERE account_id=$1)', [accountId]);
      for (const table of ['push_devices', 'notification_jobs', 'notification_preferences', 'audit_events', 'auth_sessions', 'account_roles', 'account_identities'])
        await pool.query(`DELETE FROM ${table} WHERE ${table === 'audit_events' ? 'actor_account_id' : 'account_id'}=$1`, [accountId]);
      await pool.query('DELETE FROM accounts WHERE id=$1', [accountId]);
    }
    await pool.end();
  }
});
