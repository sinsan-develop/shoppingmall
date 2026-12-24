import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { AuthRepository } from '../src/auth/repository.ts';
import { provisionInitialAdmin, completeAdminSetup } from '../src/auth/onboarding.ts';
import { issueActionToken } from '../src/auth/action-tokens.ts';
import { completePasswordReset } from '../src/auth/password-recovery.ts';
import { createAdmin, inspectAdmin, resetAdminPassword } from '../src/auth/admin-account.ts';

const database = process.env.MANAGE_ADMIN_TEST_DB;
const systemId = process.env.MANAGE_ADMIN_TEST_SYSTEM_ID;
const owner = 'owner@example.invalid';
const first = 'db-first-password-123';
const second = 'db-second-password-456';
const goal = { database, systemId };

test('terminal admin account on a disposable PostgreSQL', { skip: !database }, async (t) => {
  assert.match(database, /^shoppingmall_admin_qa_[0-9a-f]{8}$/);
  assert.notEqual(systemId, '7622490131194466339');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
  const repository = new AuthRepository(pool);
  const count = async (sql) => (await pool.query(`SELECT count(*)::int AS n FROM ${sql}`)).rows[0].n;
  const identity = await pool.query('SELECT current_database() AS db, system_identifier::text AS id FROM pg_control_system()');
  assert.deepEqual(identity.rows[0], { db: database, id: systemId });
  assert.equal(await count('accounts'), 0);
  const clear = async () => {
    await pool.query('TRUNCATE accounts CASCADE');
    await pool.query('TRUNCATE auth_action_tokens, auth_security_events');
  };
  process.env.AUTH_DELIVERY_MODE = 'mock';
  process.env.APP_ENV = 'development';
  process.env.API_HOST = '127.0.0.1';
  process.env.AUTH_LINK_ORIGIN = 'http://127.0.0.1:9091';
  process.env.AUTH_AUDIT_HMAC_KEY ??= 'q'.repeat(40);
  try {
    await t.test('wrong database or system id writes nothing', async () => {
      for (const wrong of [{ database: 'shoppingmall', systemId }, { database, systemId: '1' }]) {
        await assert.rejects(inspectAdmin(pool, wrong), /대상 DB/);
        await assert.rejects(createAdmin(pool, wrong, { email: owner, password: first }), /대상 DB/);
        await assert.rejects(resetAdminPassword(pool, wrong, { email: owner, password: first }), /대상 DB/);
      }
      assert.equal(await count('accounts'), 0);
    });

    await t.test('five simultaneous creations leave one usable admin and one audit row', async () => {
      const results = await Promise.allSettled(Array.from({ length: 5 }, () =>
        createAdmin(pool, goal, { email: owner, password: first })));
      assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
      for (const item of results) if (item.status === 'rejected') assert.match(item.reason.message, /이미/);
      assert.equal(await count('accounts'), 1);
      assert.equal(await count("account_roles WHERE role='admin'"), 1);
      assert.deepEqual(await inspectAdmin(pool, goal), { admins: 1, status: 'configured' });
      const audit = await pool.query('SELECT action,details::text AS details FROM audit_events');
      assert.equal(audit.rowCount, 1);
      assert.equal(audit.rows[0].action, 'auth.admin_create');
      assert.doesNotMatch(audit.rows[0].details, /owner|password-|scrypt/);
      assert.ok((await repository.loginEmail(owner, first, 'admin')).token);
    });

    await t.test('reset changes the password, ends sessions and revokes an open reset link', async () => {
      const session = await repository.loginEmail(owner, first, 'admin');
      assert.ok(await repository.getSession(session.token));
      const account = (await pool.query('SELECT id FROM accounts')).rows[0].id;
      const link = await issueActionToken(pool, {
        purpose: 'password_reset', email: owner, accountId: account, source: 'qa', now: new Date() });
      await assert.rejects(resetAdminPassword(pool, goal, { email: 'other@example.invalid', password: second }), /일치/);
      await resetAdminPassword(pool, goal, { email: owner, password: second });
      assert.ok(!(await repository.getSession(session.token)));
      assert.equal(await count('auth_sessions WHERE revoked_at IS NULL'), 0);
      await assert.rejects(repository.loginEmail(owner, first, 'admin'), /^Error: Invalid/);
      assert.ok((await repository.loginEmail(owner, second, 'admin')).token);
      await assert.rejects(completePasswordReset(pool, link, first, new Date(), 'qa'), /Invalid action token/);
      assert.equal(await count("audit_events WHERE action='auth.admin_reset'"), 1);
    });

    await t.test('a disabled admin is not revived by reset', async () => {
      await pool.query('UPDATE accounts SET disabled_at=now()');
      await assert.rejects(resetAdminPassword(pool, goal, { email: owner, password: first }), /일치/);
    });

    await t.test('a customer email cannot become admin and cannot be reset', async () => {
      await clear();
      const account = (await pool.query('INSERT INTO accounts DEFAULT VALUES RETURNING id')).rows[0].id;
      await pool.query("INSERT INTO account_identities(account_id,kind,identifier) VALUES ($1,'email',$2)", [account, owner]);
      await pool.query("INSERT INTO account_roles(account_id,role) VALUES ($1,'customer')", [account]);
      await assert.rejects(createAdmin(pool, goal, { email: owner, password: first }), /다른 계정/);
      await assert.rejects(resetAdminPassword(pool, goal, { email: owner, password: first }), /일치/);
      assert.equal(await count("account_roles WHERE role='admin'"), 0);
    });

    await t.test('a pending link admin is finished only by the same email and its link stops working', async () => {
      await clear();
      const messages = [];
      await provisionInitialAdmin(pool, { email: owner, ownerConfirmed: true, operatorId: 'qa', source: 'qa',
        now: new Date(), mockSink: async (message) => { messages.push(message); } });
      assert.deepEqual(await inspectAdmin(pool, goal), { admins: 1, status: 'pending' });
      await assert.rejects(createAdmin(pool, goal, { email: 'other@example.invalid', password: first }), /이미/);
      await assert.rejects(resetAdminPassword(pool, goal, { email: owner, password: first }), /일치/);
      await createAdmin(pool, goal, { email: owner, password: first });
      assert.equal(await count('accounts'), 1);
      const token = new URL(messages[0].url).hash.slice('#token='.length);
      await assert.rejects(completeAdminSetup(pool, token, second, new Date(), 'qa'), /Invalid action token/);
      assert.ok((await repository.loginEmail(owner, first, 'admin')).token);
    });

    await t.test('a failure at the last write rolls everything back', async () => {
      await clear();
      await pool.query(`CREATE FUNCTION qa_fail() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION 'qa'; END $$`);
      await pool.query('CREATE TRIGGER qa_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION qa_fail()');
      try {
        await assert.rejects(createAdmin(pool, goal, { email: owner, password: first }));
      } finally {
        await pool.query('DROP TRIGGER qa_fail ON audit_events');
        await pool.query('DROP FUNCTION qa_fail()');
      }
      for (const table of ['accounts', 'account_identities', 'account_roles', 'audit_events']) {
        assert.equal(await count(table), 0);
      }
      await createAdmin(pool, goal, { email: owner, password: first });
      assert.deepEqual(await inspectAdmin(pool, goal), { admins: 1, status: 'configured' });
    });
  } finally {
    await clear();
    await pool.end();
  }
});
