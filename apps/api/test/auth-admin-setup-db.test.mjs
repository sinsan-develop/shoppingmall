import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { AuthRepository } from '../src/auth/repository.ts';
import { provisionInitialAdmin, completeAdminSetup } from '../src/auth/onboarding.ts';
import { runInitialAdminCli } from '../scripts/provision-initial-admin.ts';
import { outcomes, overlap } from '../test-support/lock-order.mjs';

const systemId = process.env.AUTH_ADMIN_TEST_DB_SYSTEM_ID;
const expectedDatabase = 'shoppingmall_auth_admin_1010';

async function isolatedPool() {
  assert.equal(process.env.PGDATABASE, expectedDatabase);
  assert.match(systemId ?? '', /^\d+$/);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const identity = await pool.query('SELECT current_database() AS db, system_identifier::text AS id FROM pg_control_system()');
  assert.equal(identity.rows[0].db, expectedDatabase);
  assert.equal(identity.rows[0].id, systemId);
  return pool;
}

async function removeFixture(pool, email) {
  const identity = await pool.query("SELECT account_id FROM account_identities WHERE kind='email' AND identifier=$1", [email]);
  const accountId = identity.rows[0]?.account_id;
  await pool.query('DELETE FROM auth_action_tokens WHERE email=$1', [email]);
  if (accountId) {
    await pool.query('DELETE FROM audit_events WHERE actor_account_id=$1', [accountId]);
    await pool.query('DELETE FROM auth_sessions WHERE account_id=$1', [accountId]);
    await pool.query('DELETE FROM account_roles WHERE account_id=$1', [accountId]);
    await pool.query('DELETE FROM account_identities WHERE account_id=$1', [accountId]);
    await pool.query('DELETE FROM accounts WHERE id=$1', [accountId]);
  }
}

test('only a confirmed operator can provision one dormant admin; owner link enables chosen password once', {
  skip: !systemId,
}, async () => {
  const pool = await isolatedPool();
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('auth-admin-qa-fixture'))");
  const email = `admin+${randomUUID()}@example.invalid`;
  const password = 'isolated-owner-password-123';
  const now = new Date('2026-10-10T12:00:00.000Z');
  const messages = [];
  const source = `qa-${randomUUID()}`;
  const originalDelivery = [process.env.AUTH_DELIVERY_MODE, process.env.APP_ENV,
    process.env.API_HOST, process.env.AUTH_LINK_ORIGIN];
  process.env.AUTH_DELIVERY_MODE = 'mock';
  process.env.APP_ENV = 'development';
  process.env.API_HOST = '127.0.0.1';
  process.env.AUTH_LINK_ORIGIN = 'http://127.0.0.1:9091';
  try {
    const before = await pool.query("SELECT count(*)::int AS n FROM account_roles WHERE role='admin'");
    assert.equal(before.rows[0].n, 0);
    await assert.rejects(provisionInitialAdmin(pool, { email, ownerConfirmed: false, operatorId: 'qa-operator', source, now,
      mockSink: async (message) => messages.push(message) }), /confirm/i);
    assert.equal(messages.length, 0);
    const result = await provisionInitialAdmin(pool, { email, ownerConfirmed: true, operatorId: 'qa-operator', source, now,
      mockSink: async (message) => messages.push(message) });
    assert.equal(result.status, 'pending');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].email, email);
    assert.equal(messages[0].purpose, 'admin_setup');
    const firstToken = new URL(messages[0].url).hash.slice('#token='.length);
    assert.ok(firstToken.length > 32);
    const repository = new AuthRepository(pool);
    await assert.rejects(repository.loginEmail(email, password, 'admin'), /Invalid credentials/);
    const dormant = await pool.query(`SELECT i.password_hash,i.verified_at,
      (SELECT count(*)::int FROM auth_sessions s WHERE s.account_id=i.account_id) AS sessions
      FROM account_identities i WHERE i.identifier=$1`, [email]);
    assert.equal(dormant.rows[0].password_hash, null);
    assert.equal(dormant.rows[0].verified_at, null);
    assert.equal(dormant.rows[0].sessions, 0);
    await assert.rejects(provisionInitialAdmin(pool, { email: `other+${randomUUID()}@example.invalid`,
      ownerConfirmed: true, operatorId: 'qa-operator', source, now,
      mockSink: async (message) => messages.push(message) }), /admin exists/i);
    await assert.rejects(completeAdminSetup(pool, 'bad-token', password, now, source), /invalid/i);
    await provisionInitialAdmin(pool, { email, ownerConfirmed: true, operatorId: 'qa-operator',
      source, now, mockSink: async (message) => messages.push(message) });
    const secondToken = new URL(messages[1].url).hash.slice('#token='.length);
    await assert.rejects(completeAdminSetup(pool, firstToken, password, now, source), /invalid/i);
    await assert.rejects(completeAdminSetup(pool, secondToken, password,
      new Date('2026-10-10T12:31:00.000Z'), source), /invalid/i);
    const retryAt = new Date('2026-10-10T12:32:00.000Z');
    await provisionInitialAdmin(pool, { email, ownerConfirmed: true, operatorId: 'qa-operator',
      source, now: retryAt, mockSink: async (message) => messages.push(message) });
    const token = new URL(messages[2].url).hash.slice('#token='.length);
    const attempts = await Promise.allSettled([
      completeAdminSetup(pool, token, password, retryAt, source),
      completeAdminSetup(pool, token, password, retryAt, source),
    ]);
    assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
    assert.equal(attempts.filter((attempt) => attempt.status === 'rejected').length, 1);
    await assert.rejects(completeAdminSetup(pool, token, password, retryAt, source), /invalid/i);
    const activated = await pool.query('SELECT password_hash,verified_at FROM account_identities WHERE identifier=$1', [email]);
    assert.ok(activated.rows[0].password_hash?.startsWith('scrypt$'));
    assert.ok(activated.rows[0].verified_at);
    const session = await repository.loginEmail(email, password, 'admin');
    assert.equal((await repository.getSession(session.token)).role, 'admin');
    await assert.rejects(repository.loginEmail(email, password, 'customer'), /Invalid credentials/);
    await assert.rejects(provisionInitialAdmin(pool, { email, ownerConfirmed: true,
      operatorId: 'qa-operator', source, now,
      mockSink: async (message) => messages.push(message) }), /admin exists/i);
  } finally {
    await removeFixture(pool, email);
    await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('auth-admin-qa-fixture'))");
    fixtureLock.release();
    await pool.end();
    const [mode, app, host, origin] = originalDelivery;
    for (const [key, value] of Object.entries({ AUTH_DELIVERY_MODE: mode, APP_ENV: app,
      API_HOST: host, AUTH_LINK_ORIGIN: origin })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('initial admin CLI refuses missing owner proof or delivery without writing an account', {
  skip: !systemId,
}, async () => {
  const pool = await isolatedPool();
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('auth-admin-qa-fixture'))");
  const email = `admin-cli+${randomUUID()}@example.invalid`;
  const saved = [process.env.AUTH_DELIVERY_MODE, process.env.APP_ENV,
    process.env.API_HOST, process.env.AUTH_LINK_ORIGIN];
  try {
    const env = { EMAIL_TO: email, INITIAL_ADMIN_OPERATOR: `qa-operator-${randomUUID()}`,
      AUTH_DELIVERY_MODE: 'mock', APP_ENV: 'development', API_HOST: '127.0.0.1',
      AUTH_LINK_ORIGIN: 'http://127.0.0.1:9091',
      DATABASE_URL: process.env.DATABASE_URL, PGDATABASE: expectedDatabase,
      AUTH_ADMIN_TEST_DB_SYSTEM_ID: systemId };
    await assert.rejects(runInitialAdminCli(pool, [], env), /confirmation/i);
    await assert.rejects(runInitialAdminCli(pool, ['--owner-confirmed'], env), /delivery/i);
    const identities = await pool.query("SELECT count(*)::int AS n FROM account_identities WHERE identifier=$1", [email]);
    assert.equal(identities.rows[0].n, 0);
    process.env.AUTH_DELIVERY_MODE = 'mock';
    process.env.APP_ENV = 'development';
    process.env.API_HOST = '127.0.0.1';
    process.env.AUTH_LINK_ORIGIN = 'http://127.0.0.1:9091';
    const messages = [];
    const result = await runInitialAdminCli(pool, ['--owner-confirmed'], env,
      async (message) => messages.push(message));
    assert.equal(result.status, 'pending');
    assert.equal(messages.length, 1);
    assert.equal(messages[0].email, email);
  } finally {
    await removeFixture(pool, email);
    await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('auth-admin-qa-fixture'))");
    fixtureLock.release();
    await pool.end();
    for (const [key, value] of Object.entries({ AUTH_DELIVERY_MODE: saved[0], APP_ENV: saved[1],
      API_HOST: saved[2], AUTH_LINK_ORIGIN: saved[3] })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('an existing admin grant without an email identity still blocks initial provisioning', {
  skip: !systemId,
}, async () => {
  const pool = await isolatedPool();
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('auth-admin-qa-fixture'))");
  const email = `admin-orphan+${randomUUID()}@example.invalid`;
  let accountId;
  try {
    const account = await pool.query('INSERT INTO accounts DEFAULT VALUES RETURNING id');
    accountId = account.rows[0].id;
    await pool.query("INSERT INTO account_roles(account_id,role) VALUES ($1,'admin')", [accountId]);
    await assert.rejects(provisionInitialAdmin(pool, {
      email, ownerConfirmed: true,
      operatorId: 'qa-operator', source: `qa-${randomUUID()}`, now: new Date(),
      mockSink: async () => {},
    }), /Initial admin exists/);
    const count = await pool.query("SELECT count(*)::int AS n FROM account_roles WHERE role='admin'");
    assert.equal(count.rows[0].n, 1);
  } finally {
    await removeFixture(pool, email);
    if (accountId) {
      await pool.query('DELETE FROM account_roles WHERE account_id=$1', [accountId]);
      await pool.query('DELETE FROM accounts WHERE id=$1', [accountId]);
    }
    await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('auth-admin-qa-fixture'))");
    fixtureLock.release();
    await pool.end();
  }
});

for (const [locked, pauseAfter, resend] of [
  // 설정이 먼저 끝나면 재발송은 이미 있는 관리자로 거절된다
  ['the admin role', /^SELECT account_id,seller_id FROM account_roles WHERE role='admin' FOR UPDATE/, 'Initial admin exists'],
  // 재발송이 이메일까지 잠갔으면 설정이 기다렸다가 끝난다. 새 링크로는 비밀번호를 다시 정할 수 없다
  ['the admin email', /^SELECT disabled_at FROM accounts WHERE id=\$1 FOR/, 'ok'],
]) test(`resending the admin link after locking ${locked} while the owner completes the setup leaves one working admin`, {
  skip: !systemId,
}, async () => {
  const pool = await isolatedPool();
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('auth-admin-qa-fixture'))");
  const email = `admin+${randomUUID()}@example.invalid`;
  const password = 'isolated-owner-password-123';
  const now = new Date();
  const source = `qa-${randomUUID()}`;
  const messages = [];
  const env = { AUTH_DELIVERY_MODE: 'mock', APP_ENV: 'development', API_HOST: '127.0.0.1',
    AUTH_LINK_ORIGIN: 'http://127.0.0.1:9091' };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const provision = (db) => provisionInitialAdmin(db, { email, ownerConfirmed: true, operatorId: 'qa-operator',
    source, now, mockSink: async (message) => messages.push(message) });
  try {
    await provision(pool);
    const token = new URL(messages[0].url).hash.slice('#token='.length);
    const results = await overlap(pool, pauseAfter,
      provision, () => completeAdminSetup(pool, token, password, now, source), { mustWait: resend === 'ok' });
    assert.deepEqual(outcomes(results), [resend, 'ok']);
    for (const message of messages.slice(1)) await assert.rejects(completeAdminSetup(pool,
      new URL(message.url).hash.slice('#token='.length), 'another-password-456', now, source), /Invalid action token/);
    assert.ok((await new AuthRepository(pool).loginEmail(email, password, 'admin')).token);
  } finally {
    await removeFixture(pool, email);
    await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('auth-admin-qa-fixture'))");
    fixtureLock.release();
    await pool.end();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('resending the admin link while the configured owner logs in refuses the resend and keeps the login', {
  skip: !systemId,
}, async () => {
  const pool = await isolatedPool();
  const fixtureLock = await pool.connect();
  await fixtureLock.query("SELECT pg_advisory_lock(hashtext('auth-admin-qa-fixture'))");
  const email = `admin+${randomUUID()}@example.invalid`;
  const password = 'isolated-owner-password-123';
  const now = new Date();
  const source = `qa-${randomUUID()}`;
  const messages = [];
  const env = { AUTH_DELIVERY_MODE: 'mock', APP_ENV: 'development', API_HOST: '127.0.0.1',
    AUTH_LINK_ORIGIN: 'http://127.0.0.1:9091' };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const provision = (db) => provisionInitialAdmin(db, { email, ownerConfirmed: true, operatorId: 'qa-operator',
    source, now, mockSink: async (message) => messages.push(message) });
  try {
    await provision(pool);
    const token = new URL(messages[0].url).hash.slice('#token='.length);
    await completeAdminSetup(pool, token, password, now, source);
    const results = await overlap(pool, /^SELECT disabled_at FROM accounts WHERE id=\$1 FOR/,
      provision, () => new AuthRepository(pool).loginEmail(email, password, 'admin'));
    assert.deepEqual(outcomes(results), ['Initial admin exists', 'ok']);
    assert.equal((await new AuthRepository(pool).getSession(results[1].value.token)).role, 'admin');
  } finally {
    await removeFixture(pool, email);
    await fixtureLock.query("SELECT pg_advisory_unlock(hashtext('auth-admin-qa-fixture'))");
    fixtureLock.release();
    await pool.end();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
