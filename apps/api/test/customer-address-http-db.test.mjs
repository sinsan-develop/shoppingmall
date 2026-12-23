import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.ts';
import { AuthRepository } from '../src/auth/repository.ts';

const origin = 'http://127.0.0.1:9091';
const home = { label: '집', recipientName: '가상고객', phone: '010-0000-1234',
  postalCode: '00000', line1: '가상 주소 1', line2: '', isDefault: false };

test('customer manages only own delivery addresses without duplicates or lost defaults', {
  skip: !process.env.DATABASE_URL,
}, async (t) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const auth = new AuthRepository(pool);
  const password = 'test-only-password-12345';
  const accounts = [];
  let app;
  try {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    const customer = async () => {
      const email = `qa+${randomUUID()}@example.invalid`;
      accounts.push(await auth.createCustomerAccount(email, password));
      const login = await fetch(`${base}/auth/login`, { method: 'POST',
        headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
      const cookie = login.headers.get('set-cookie').split(';')[0];
      return (method, path = '', body = undefined, headers = {}) => fetch(`${base}/customer/addresses${path}`, {
        method, headers: { cookie, origin, 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body) });
    };
    const mine = await customer();
    const other = await customer();
    const labels = async (send = mine) => (await (await send('GET')).json())
      .map(({ label, isDefault }) => `${label}${isDefault ? '*' : ''}`);
    const add = async (input, headers) => {
      const response = await mine('POST', '', { ...home, ...input }, headers);
      assert.equal(response.status, 201);
      return (await response.json()).id;
    };

    let first; let second;
    await t.test('the default address is listed first, then oldest first', async () => {
      first = await add({ isDefault: true });
      second = await add({ label: '회사', isDefault: true });
      await add({ label: '부모님' });
      assert.deepEqual(await labels(), ['회사*', '집', '부모님']);
    });

    await t.test('a retried save with the same key is stored once; changed content conflicts', async () => {
      const key = { 'idempotency-key': randomUUID() };
      const id = await add({ label: '재시도' }, key);
      assert.equal(await add({ label: '재시도' }, key), id);
      assert.equal((await labels()).filter((label) => label === '재시도').length, 1);
      assert.equal((await mine('POST', '', { ...home, label: '다른 내용' }, key)).status, 409);
      assert.equal((await other('POST', '', { ...home, label: '재시도' }, key)).status, 409);
      assert.equal((await mine('POST', '', home, { 'idempotency-key': 'not-a-uuid' })).status, 400);
      const both = { 'idempotency-key': randomUUID() };
      const ids = await Promise.all([add({ label: '동시' }, both), add({ label: '동시' }, both)]);
      assert.equal(ids[0], ids[1]);
      assert.equal((await mine('DELETE', `/${ids[0]}`)).status, 200);
      assert.equal((await mine('POST', '', { ...home, label: '동시' }, both)).status, 409);
      assert.equal((await mine('DELETE', `/${id}`)).status, 200);
    });

    await t.test('an edit replaces the content and can move the default', async () => {
      const response = await mine('PUT', `/${first}`, { ...home, label: '새집', line1: '가상 주소 2', isDefault: true });
      assert.equal(response.status, 200);
      assert.deepEqual(await labels(), ['새집*', '회사', '부모님']);
      assert.equal((await (await mine('GET')).json())[0].line1, '가상 주소 2');
      assert.equal((await mine('PUT', `/${first}`, { ...home, phone: '12345' })).status, 400);
      assert.deepEqual(await labels(), ['새집*', '회사', '부모님']);
    });

    await t.test('simultaneous default changes leave exactly one default', async () => {
      const results = await Promise.all([first, second].map((id) =>
        mine('PUT', `/${id}`, { ...home, label: '경쟁', isDefault: true })));
      assert.deepEqual(results.map(({ status }) => status), [200, 200]);
      assert.equal((await labels()).filter((label) => label.endsWith('*')).length, 1);
    });

    await t.test('a removed address leaves the list for good', async () => {
      assert.equal((await mine('DELETE', `/${second}`)).status, 200);
      assert.equal((await labels()).length, 2);
      assert.equal((await mine('DELETE', `/${second}`)).status, 404);
      assert.equal((await mine('PUT', `/${second}`, home)).status, 404);
      const row = (await pool.query('SELECT deleted_at,is_default FROM customer_addresses WHERE id=$1', [second])).rows[0];
      assert.ok(row.deleted_at);
      assert.equal(row.is_default, false);
    });

    await t.test('others, untrusted origins and malformed ids are refused', async () => {
      const before = await labels();
      assert.equal((await other('PUT', `/${first}`, home)).status, 404);
      assert.equal((await other('DELETE', `/${first}`)).status, 404);
      for (const method of ['PUT', 'DELETE']) {
        assert.equal((await mine(method, `/${first}`, home, { origin: 'https://untrusted.invalid' })).status, 403);
        assert.equal((await mine(method, '/not-a-uuid', home)).status, 400);
        assert.equal((await mine(method, `/${first}`, home, { cookie: '' })).status, 401);
      }
      assert.deepEqual(await labels(), before);
      assert.deepEqual(await labels(other), []);
    });

    await t.test('each change is audited once without address contents', async () => {
      const audit = await pool.query(`SELECT action,count(*)::int AS n,bool_or(details::text LIKE '%가상%') AS leaked
        FROM audit_events WHERE actor_account_id=$1 AND target_type='customer_address' GROUP BY action ORDER BY action`, [accounts[0]]);
      assert.deepEqual(audit.rows.map(({ action, n }) => [action, n]), [
        ['customer.address_add', 5], ['customer.address_delete', 3], ['customer.address_update', 3]]);
      assert.ok(audit.rows.every(({ leaked }) => !leaked));
    });
  } finally {
    if (app) await app.close();
    for (const accountId of accounts) {
      for (const table of ['customer_addresses', 'audit_events', 'auth_sessions', 'account_roles', 'account_identities'])
        await pool.query(`DELETE FROM ${table} WHERE ${table === 'audit_events' ? 'actor_account_id' : 'account_id'}=$1`, [accountId]);
      await pool.query('DELETE FROM accounts WHERE id=$1', [accountId]);
    }
    await pool.end();
  }
});
