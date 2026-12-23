import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.ts';
import { AuthRepository } from '../src/auth/repository.ts';

const origin = 'http://127.0.0.1:9091';
const password = 'test-only-password-12345';

test('a deletion request is visible to its customer and to admins only', {
  skip: !process.env.DATABASE_URL,
}, async (t) => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const auth = new AuthRepository(pool);
  const accounts = [];
  let app;
  try {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    const person = async (role = 'customer') => {
      const email = `qa+${randomUUID()}@example.invalid`;
      const id = await auth.createCustomerAccount(email, password);
      accounts.push(id);
      if (role !== 'customer') await pool.query('UPDATE account_roles SET role=$2 WHERE account_id=$1', [id, role]);
      const login = await fetch(`${base}/auth/login`, { method: 'POST',
        headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password, role }) });
      assert.equal(login.status, 201);
      const cookie = login.headers.get('set-cookie').split(';')[0];
      return { id, email, send: (path, method = 'GET') => fetch(base + path, { method, headers: { cookie, origin } }) };
    };
    const mine = await person();
    const other = await person();
    const admin = await person('admin');
    const own = async (who) => (await (await who.send('/customer/deletion-request')).json()).request;

    await t.test('the customer sees nothing before and the received request after', async () => {
      assert.equal(await own(mine), null);
      assert.equal((await mine.send('/customer/deletion-request', 'POST')).status, 201);
      const request = await own(mine);
      assert.equal(request.status, 'requested');
      assert.ok(Date.now() - Date.parse(request.requestedAt) < 60000);
      assert.deepEqual(Object.keys(request).sort(), ['requestedAt', 'status']);
      assert.equal(await own(other), null);
    });

    await t.test('an admin lists open requests oldest first with a masked contact', async () => {
      assert.equal((await other.send('/customer/deletion-request', 'POST')).status, 201);
      const response = await admin.send('/admin/deletion-requests');
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control'), /no-store/);
      const text = await response.text();
      assert.ok(!text.includes(mine.email) && !text.includes(other.email));
      const { total, pageSize, items } = JSON.parse(text);
      assert.equal(total, 2);
      assert.equal(pageSize, 50);
      assert.deepEqual(items.map(({ accountId }) => accountId), [mine.id, other.id]);
      assert.deepEqual(items[0].contacts, ['qa***@example.invalid']);
      assert.deepEqual(Object.keys(items[0]).sort(), ['accountId', 'contacts', 'id', 'requestedAt', 'status']);
    });

    await t.test('pages do not overlap and completed requests leave the list', async () => {
      const extra = [];
      for (let i = 0; i < 50; i += 1) extra.push((await pool.query('INSERT INTO accounts DEFAULT VALUES RETURNING id')).rows[0].id);
      accounts.push(...extra);
      await pool.query('INSERT INTO account_deletion_requests(account_id) SELECT unnest($1::uuid[])', [extra]);
      const [one, two] = await Promise.all([1, 2].map(async (page) =>
        (await admin.send(`/admin/deletion-requests?page=${page}`)).json()));
      assert.deepEqual([one.total, one.items.length, two.items.length], [52, 50, 2]);
      assert.equal(new Set([...one.items, ...two.items].map(({ id }) => id)).size, 52);
      await pool.query("UPDATE account_deletion_requests SET status='completed' WHERE account_id=ANY($1::uuid[])", [[...extra, other.id]]);
      assert.equal((await (await admin.send('/admin/deletion-requests')).json()).total, 1);
      assert.equal(await own(other), null);
      for (const page of ['0', 'x', '1.5', '-1', '999999999999'])
        assert.equal((await admin.send(`/admin/deletion-requests?page=${page}`)).status, 400);
    });

    await t.test('everyone else is refused', async () => {
      assert.equal((await fetch(`${base}/admin/deletion-requests`)).status, 401);
      assert.equal((await mine.send('/admin/deletion-requests')).status, 403);
      assert.equal((await fetch(`${base}/customer/deletion-request`)).status, 401);
      assert.equal((await admin.send('/customer/deletion-request')).status, 403);
    });
  } finally {
    if (app) await app.close();
    for (const table of ['account_deletion_requests', 'audit_events', 'auth_sessions', 'account_roles', 'account_identities'])
      await pool.query(`DELETE FROM ${table} WHERE ${table === 'audit_events' ? 'actor_account_id' : 'account_id'}=ANY($1::uuid[])`, [accounts]);
    await pool.query('DELETE FROM accounts WHERE id=ANY($1::uuid[])', [accounts]);
    await pool.end();
  }
});
