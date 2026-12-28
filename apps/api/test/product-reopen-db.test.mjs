import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.ts';
import { AuthRepository } from '../src/auth/repository.ts';
import { ImageQuarantine } from '../src/catalog/image-quarantine.ts';
import { ProductDrafts } from '../src/catalog/product-drafts.ts';
import { ProductReviews } from '../src/catalog/product-reviews.ts';
import { PublicProducts } from '../src/catalog/public-products.ts';
import { InventoryService } from '../src/inventory/service.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const password = 'test-only-password-12345';
const origin = 'http://127.0.0.1:9091';
const pass = async () => {};

/** Own accounts, sellers, categories and upload folder; only this fixture's rows are removed. */
async function fixture(run) {
  const application = `reopen-${randomUUID()}`;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, application_name: application });
  const previous = { enabled: process.env.ENABLE_LOCAL_UPLOAD, root: process.env.SHOPPINGMALL_UPLOAD_ROOT };
  const root = await mkdtemp(join(tmpdir(), 'shoppingmall-upload-reopen-'));
  const suffix = randomUUID().slice(0, 8);
  const accounts = []; const sellers = []; const categories = []; let groupId;
  try {
    process.env.ENABLE_LOCAL_UPLOAD = '1';
    process.env.SHOPPINGMALL_UPLOAD_ROOT = root;
    const auth = new AuthRepository(pool);
    const one = async (sql, values) => (await pool.query(sql, values)).rows[0].id;
    groupId = await one('INSERT INTO seller_categories(name) VALUES ($1) RETURNING id', [`qa-${suffix}-group`]);
    const account = async (role) => {
      const email = `qa+${randomUUID()}@example.invalid`;
      const accountId = await auth.createCustomerAccount(email, password);
      accounts.push(accountId);
      if (role === 'admin') {
        await pool.query('INSERT INTO account_roles(account_id,role) VALUES ($1,$2)', [accountId, 'admin']);
        return { email, actor: { accountId, role } };
      }
      if (role === 'customer') return { email, actor: { accountId, role } };
      const sellerId = await one('INSERT INTO sellers(category_id,display_name) VALUES ($1,$2) RETURNING id',
        [groupId, `qa-${suffix}-seller-${sellers.length}`]);
      sellers.push(sellerId);
      await pool.query('INSERT INTO account_roles(account_id,role,seller_id) VALUES ($1,$2,$3)', [accountId, role, sellerId]);
      return { email, actor: { accountId, role, sellerId } };
    };
    const seller = await account('seller'); const other = await account('seller'); const admin = await account('admin');
    const customer = await account('customer');
    const majorId = await one('INSERT INTO product_categories(name) VALUES ($1) RETURNING id', [`qa-${suffix}-major`]);
    categories.unshift(majorId);
    const minorId = await one('INSERT INTO product_categories(parent_id,name) VALUES ($1,$2) RETURNING id',
      [majorId, `qa-${suffix}-minor`]);
    categories.unshift(minorId);
    const store = new ImageQuarantine(root);
    const drafts = new ProductDrafts(pool); const reviews = new ProductReviews(pool);
    const input = (title = '시험 고추', priceWon = 23000) => ({ categoryId: minorId, title, description: '재제출 시험',
      originLabel: '전국', shippingMode: 'seller_direct', options: [{ name: '500g', priceWon }] });
    const submitted = async (title) => {
      const created = await drafts.create(seller.actor, input(title));
      await drafts.addImage(seller.actor, created.productId, created.revisionId, 'thumbnail', png, 'image/png', store);
      await drafts.submit(seller.actor, created.productId, created.revisionId);
      return created;
    };
    const seen = async (revisionId) => (await reviews.listPending(admin.actor))
      .find((item) => item.revisionId === revisionId).proposedAt.toISOString();
    const owned = async (productId) => (await drafts.listOwned(seller.actor)).find((item) => item.productId === productId);
    await run({ application, pool, store, drafts, reviews, seller, other, admin, customer, input, submitted, seen, owned });
  } finally {
    const products = '(SELECT id FROM products WHERE seller_id=ANY($1::uuid[]))';
    const revisions = `(SELECT id FROM product_revisions WHERE product_id IN ${products})`;
    const options = `(SELECT id FROM product_options WHERE revision_id IN ${revisions})`;
    await pool.query('DELETE FROM audit_events WHERE actor_account_id=ANY($1::uuid[])', [accounts]);
    for (const sql of [`product_publications WHERE product_id IN ${products}`,
      `stock_change_requests WHERE option_id IN ${options}`, `inventory_levels WHERE option_id IN ${options}`,
      `product_images WHERE revision_id IN ${revisions}`, `product_options WHERE revision_id IN ${revisions}`,
      `product_revisions WHERE product_id IN ${products}`, 'products WHERE seller_id=ANY($1::uuid[])']) {
      await pool.query(`DELETE FROM ${sql}`, [sellers]);
    }
    for (const id of categories) await pool.query('DELETE FROM product_categories WHERE id=$1', [id]);
    for (const table of ['auth_sessions', 'account_roles', 'account_identities']) {
      await pool.query(`DELETE FROM ${table} WHERE account_id=ANY($1::uuid[])`, [accounts]);
    }
    await pool.query('DELETE FROM accounts WHERE id=ANY($1::uuid[])', [accounts]);
    await pool.query('DELETE FROM sellers WHERE id=ANY($1::uuid[])', [sellers]);
    if (groupId) await pool.query('DELETE FROM seller_categories WHERE id=$1', [groupId]);
    await pool.end();
    await rm(root, { recursive: true });
    for (const [key, value] of [['ENABLE_LOCAL_UPLOAD', previous.enabled], ['SHOPPINGMALL_UPLOAD_ROOT', previous.root]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
const options = { skip: !process.env.DATABASE_URL };

test('a rejected first product shows its reason, reopens with photo and stock, and can be published', options, () =>
  fixture(async ({ pool, store, drafts, reviews, seller, other, admin, input, submitted, seen, owned }) => {
    const { productId, revisionId } = await submitted('시험 고추');
    const inventory = new InventoryService(pool);
    const optionId = (await pool.query('SELECT id FROM product_options WHERE revision_id=$1', [revisionId])).rows[0].id;
    await inventory.setStock(seller.actor, optionId, 5);
    assert.equal((await owned(productId)).rejection, null);
    await reviews.reject(admin.actor, revisionId, '대표 사진이 흐립니다');

    const rejected = await owned(productId);
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.revisionId, revisionId);
    assert.equal(rejected.isPublished, false);
    assert.deepEqual(Object.keys(rejected).sort(),
      ['categoryId', 'isPublished', 'productId', 'rejection', 'revisionId', 'status', 'title']);
    assert.deepEqual(Object.keys(rejected.rejection).sort(), ['reason', 'reviewedAt', 'revisionId', 'title']);
    assert.equal(rejected.rejection.revisionId, revisionId);
    assert.equal(rejected.rejection.title, '시험 고추');
    assert.equal(rejected.rejection.reason, '대표 사진이 흐립니다');
    assert.ok(rejected.rejection.reviewedAt instanceof Date);
    assert.equal((await drafts.listOwned(other.actor)).length, 0);

    await assert.rejects(drafts.reopen(other.actor, productId, revisionId), /Forbidden/);
    await assert.rejects(drafts.reopen(admin.actor, productId, revisionId), /Forbidden/);
    await assert.rejects(drafts.reopen(seller.actor, productId, randomUUID()), /Forbidden/);
    await assert.rejects(drafts.reopen(seller.actor, 'bad', revisionId), /Invalid proposal target/);
    assert.deepEqual(await drafts.reopen(seller.actor, productId, revisionId), { productId, revisionId, status: 'draft' });
    await assert.rejects(drafts.reopen(seller.actor, productId, revisionId), /Rejected revision required/);

    const reopened = await owned(productId);
    assert.equal(reopened.status, 'draft');
    assert.equal(reopened.rejection.reason, '대표 사진이 흐립니다');
    assert.equal((await drafts.listImages(seller.actor, productId, revisionId)).length, 1);
    assert.deepEqual((await inventory.listOwned(seller.actor)).map((item) => [item.optionId, item.onHand]), [[optionId, 5]]);
    const reason = (await pool.query(`SELECT details,actor_account_id,seller_id FROM audit_events
      WHERE target_id=$1 AND action='product.proposal_reopen'`, [revisionId])).rows;
    assert.equal(reason.length, 1);
    assert.deepEqual(reason[0].details, { reviewReason: '대표 사진이 흐립니다',
      reviewedAt: rejected.rejection.reviewedAt.toISOString() });
    assert.equal(reason[0].seller_id, seller.actor.sellerId);

    await drafts.update(seller.actor, productId, revisionId, input('고친 고추', 25000));
    await drafts.submit(seller.actor, productId, revisionId);
    assert.equal((await owned(productId)).status, 'pending');
    assert.equal((await owned(productId)).rejection, null);
    await reviews.reject(admin.actor, revisionId, '산지가 다릅니다', await seen(revisionId));
    await drafts.reopen(seller.actor, productId, revisionId);
    assert.deepEqual((await pool.query(`SELECT details->>'reviewReason' AS reason FROM audit_events
      WHERE target_id=$1 AND action='product.proposal_reopen' ORDER BY occurred_at`, [revisionId])).rows
      .map((row) => row.reason), ['대표 사진이 흐립니다', '산지가 다릅니다']);
    await drafts.submit(seller.actor, productId, revisionId);
    await reviews.approve(admin.actor, revisionId, store, pass, await seen(revisionId));
    const published = await new PublicProducts(pool).get(productId);
    assert.equal(published.title, '고친 고추');
    assert.equal((await owned(productId)).status, 'approved');
    assert.equal((await owned(productId)).rejection, null);
    await assert.rejects(drafts.reopen(seller.actor, productId, revisionId), /Rejected revision required/);
  }));

test('a rejected change keeps the selling product on the list and reopens only while it is the latest', options, () =>
  fixture(async ({ pool, store, drafts, reviews, seller, admin, input, submitted, owned }) => {
    const { productId, revisionId } = await submitted('판매 고추');
    await reviews.approve(admin.actor, revisionId, store, pass);
    const second = await drafts.createRevision(seller.actor, productId, store);
    await drafts.update(seller.actor, productId, second.revisionId, input('새 고추', 30000));
    await drafts.submit(seller.actor, productId, second.revisionId);
    await reviews.reject(admin.actor, second.revisionId, '가격 근거가 없습니다');
    const listed = await owned(productId);
    assert.deepEqual([listed.revisionId, listed.title, listed.status, listed.isPublished],
      [revisionId, '판매 고추', 'approved', true]);
    assert.equal(listed.rejection.revisionId, second.revisionId);
    assert.equal(listed.rejection.title, '새 고추');
    await drafts.reopen(seller.actor, productId, second.revisionId);
    const reopened = await owned(productId);
    assert.deepEqual([reopened.revisionId, reopened.status, reopened.rejection.reason],
      [second.revisionId, 'draft', '가격 근거가 없습니다']);
    assert.equal((await drafts.getEditable(seller.actor, productId, second.revisionId)).options[0].priceWon, 30000);
    assert.equal((await new PublicProducts(pool).get(productId)).revisionId, revisionId);
    await assert.rejects(drafts.createRevision(seller.actor, productId, store), /Active revision already exists/);
    await drafts.submit(seller.actor, productId, second.revisionId);
    const at = (await reviews.listPending(admin.actor)).find((item) => item.revisionId === second.revisionId).proposedAt;
    await reviews.reject(admin.actor, second.revisionId, '다시 확인', at.toISOString());
    const third = await drafts.createRevision(seller.actor, productId, store);
    assert.equal((await owned(productId)).revisionId, third.revisionId);
    assert.equal((await owned(productId)).rejection, null);
    await assert.rejects(drafts.reopen(seller.actor, productId, second.revisionId), /Latest revision required/);
  }));

test('reopening and starting another change at once leaves one active revision', options, () =>
  fixture(async ({ application, pool, store, drafts, reviews, seller, admin, submitted }) => {
    for (const reopenFirst of [true, false]) {
      const { productId, revisionId } = await submitted(`경합 ${reopenFirst}`);
      await reviews.approve(admin.actor, revisionId, store, pass);
      const second = await drafts.createRevision(seller.actor, productId, store);
      await drafts.submit(seller.actor, productId, second.revisionId);
      await reviews.reject(admin.actor, second.revisionId, '경합 시험');
      const holder = await pool.connect();
      let results;
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT id FROM products WHERE id=$1 FOR UPDATE', [productId]);
        const waiting = async (count) => {
          for (let i = 0; i < 200; i++) {
            const n = (await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE application_name=$1 AND wait_event_type='Lock'`, [application])).rows[0].n;
            if (n >= count) return;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          throw new Error('Requests did not reach the product lock');
        };
        const steps = [() => drafts.reopen(seller.actor, productId, second.revisionId),
          () => drafts.createRevision(seller.actor, productId, store)];
        if (!reopenFirst) steps.reverse();
        const first = steps[0](); first.catch(() => {});
        await waiting(1);
        const last = steps[1](); last.catch(() => {});
        await waiting(2);
        await holder.query('COMMIT');
        results = await Promise.allSettled([first, last]);
      } finally { holder.release(); }
      assert.deepEqual(results.map((result) => result.status), ['fulfilled', 'rejected'], String(results[0].reason));
      assert.match(String(results[1].reason), reopenFirst ? /Active revision already exists/ : /Latest revision required/);
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM product_revisions
        WHERE product_id=$1 AND status IN ('draft','pending')`, [productId])).rows[0].n, 1);
    }
  }));

test('a stale review screen can neither approve nor reject a resubmitted product', options, () =>
  fixture(async ({ pool, store, drafts, reviews, seller, admin, input, submitted, seen }) => {
    const { productId, revisionId } = await submitted('심사 고추');
    const old = await seen(revisionId);
    const resubmit = async (price, expected) => {
      await reviews.reject(admin.actor, revisionId, '가격 확인', expected);
      await drafts.reopen(seller.actor, productId, revisionId);
      await drafts.update(seller.actor, productId, revisionId, input('심사 고추', price));
      await drafts.submit(seller.actor, productId, revisionId);
    };
    await assert.rejects(reviews.approve(admin.actor, revisionId, store, pass, 'yesterday'), /Invalid proposal time/);
    await assert.rejects(reviews.reject(admin.actor, revisionId, '사유', null), /Invalid proposal time/);
    await resubmit(99000, old);
    await assert.rejects(reviews.approve(admin.actor, revisionId, store, pass, old), /Proposal changed/);
    await assert.rejects(reviews.approve(admin.actor, revisionId, store, pass), /Proposal changed/);
    await assert.rejects(reviews.reject(admin.actor, revisionId, '옛 사유', old), /Proposal changed/);
    await assert.rejects(reviews.reject(admin.actor, revisionId, '옛 사유'), /Proposal changed/);
    const current = await seen(revisionId);
    await assert.rejects(reviews.approve(admin.actor, revisionId, store,
      async () => { await resubmit(77000, current); }, current), /Proposal changed/);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM product_publications WHERE product_id=$1',
      [productId])).rows[0].n, 0);
    await reviews.approve(admin.actor, revisionId, store, pass, await seen(revisionId));
    assert.equal((await new PublicProducts(pool).get(productId)).options[0].priceWon, 77000);
  }));

test('a photo removed while it is being scanned reports the changed proposal, not a missing file', options, () =>
  fixture(async ({ pool, store, drafts, reviews, seller, admin, input, seen }) => {
    const { productId, revisionId } = await drafts.create(seller.actor, input('사진 고추'));
    const photos = [];
    for (const purpose of ['thumbnail', 'detail']) {
      photos.push(await drafts.addImage(seller.actor, productId, revisionId, purpose, png, 'image/png', store));
    }
    await drafts.submit(seller.actor, productId, revisionId);
    const shown = await seen(revisionId);
    const last = (await pool.query('SELECT id FROM product_images WHERE revision_id=$1 ORDER BY id DESC LIMIT 1',
      [revisionId])).rows[0].id;
    let scans = 0;
    const change = async () => {
      if (scans++) return;
      await reviews.reject(admin.actor, revisionId, '사진 확인', await seen(revisionId));
      await drafts.reopen(seller.actor, productId, revisionId);
      await drafts.removeImage(seller.actor, productId, revisionId, last, store);
      await drafts.addImage(seller.actor, productId, revisionId, last === photos[0].id ? 'thumbnail' : 'detail', png, 'image/png', store);
      await drafts.submit(seller.actor, productId, revisionId);
    };
    await assert.rejects(reviews.approve(admin.actor, revisionId, store, change, shown), /Proposal changed/);
    assert.equal(scans, 1);
  }));

test('the reopen route enforces session, role, origin and state, and review routes report a changed proposal', options, () =>
  fixture(async ({ pool, store, drafts, reviews, seller, other, admin, customer, submitted, seen }) => {
    const { productId, revisionId } = await submitted('경로 고추');
    const old = await seen(revisionId);
    await reviews.reject(admin.actor, revisionId, '경로 시험');
    const app = await createApp();
    const clamd = createServer((socket) => {
      let tail = Buffer.alloc(0);
      socket.on('error', () => {});
      socket.on('data', (chunk) => {
        tail = Buffer.concat([tail, chunk]).subarray(-4);
        if (tail.length === 4 && tail.readUInt32BE() === 0) socket.end('stream: OK\0');
      });
    });
    const previousPort = process.env.CLAMD_PORT;
    try {
      await new Promise((resolve) => clamd.listen(0, '127.0.0.1', resolve));
      process.env.CLAMD_PORT = String(clamd.address().port);
      await app.listen(0, '127.0.0.1');
      const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
      const login = async ({ email, actor }) => {
        const response = await fetch(`${base}/auth/login`, { method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ email, password, role: actor.role }) });
        assert.equal(response.status, 201);
        return response.headers.get('set-cookie').split(';')[0];
      };
      const [mine, others, operator, buyer] = [await login(seller), await login(other), await login(admin), await login(customer)];
      const url = `${base}/catalog/seller/products/${productId}/revisions/${revisionId}`;
      const post = (target, cookie, body, from = origin) => fetch(target, { method: 'POST',
        headers: { origin: from, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      assert.equal((await post(`${url}/reopen`)).status, 401);
      assert.equal((await post(`${url}/reopen`, operator)).status, 403);
      assert.equal((await post(`${url}/reopen`, others)).status, 403);
      assert.equal((await post(`${url}/reopen`, buyer)).status, 403);
      assert.equal((await post(`${url}/reopen`, mine, undefined, 'https://untrusted.invalid')).status, 403);
      assert.equal((await post(`${base}/catalog/seller/products/${productId}/revisions/bad/reopen`, mine)).status, 400);
      const listed = await (await fetch(`${base}/catalog/seller/products`, { headers: { cookie: mine } })).json();
      assert.equal(listed[0].rejection.reason, '경로 시험');
      const reopened = await post(`${url}/reopen`, mine);
      assert.equal(reopened.status, 201);
      assert.deepEqual(await reopened.json(), { productId, revisionId, status: 'draft' });
      assert.equal((await post(`${url}/reopen`, mine)).status, 409);
      assert.equal((await post(`${url}/submit`, mine)).status, 201);
      const review = `${base}/catalog/admin/proposals/${revisionId}`;
      assert.equal((await post(`${review}/reject`, operator, { reason: '사유', proposedAt: 'bad' })).status, 400);
      assert.equal((await post(`${review}/approve`, operator, { proposedAt: 1 })).status, 400);
      const stale = await post(`${review}/reject`, operator, { reason: '옛 사유', proposedAt: old });
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).status, 'proposal_changed');
      const staleApproval = await post(`${review}/approve`, operator, { proposedAt: old });
      assert.equal(staleApproval.status, 409);
      assert.equal((await staleApproval.json()).status, 'proposal_changed');
      const queue = await (await fetch(`${base}/catalog/admin/proposals`, { headers: { cookie: operator } })).json();
      const { proposedAt } = queue.find((item) => item.revisionId === revisionId);
      assert.equal((await post(`${review}/reject`, operator, { reason: '새 사유', proposedAt })).status, 201);
      assert.equal((await post(`${url}/reopen`, mine)).status, 201);
      assert.equal((await post(`${url}/submit`, mine)).status, 201);
      const latest = await (await fetch(`${base}/catalog/admin/proposals`, { headers: { cookie: operator } })).json();
      assert.equal((await post(`${review}/approve`, operator,
        { proposedAt: latest.find((item) => item.revisionId === revisionId).proposedAt })).status, 201);
      const second = await drafts.createRevision(seller.actor, productId, store);
      await drafts.submit(seller.actor, productId, second.revisionId);
      await reviews.reject(admin.actor, second.revisionId, '지난 수정안');
      await drafts.createRevision(seller.actor, productId, store);
      const superseded = await post(`${base}/catalog/seller/products/${productId}/revisions/${second.revisionId}/reopen`, mine);
      assert.equal(superseded.status, 409);
      assert.equal((await superseded.json()).reason, 'Latest revision required');
      assert.equal((await pool.query('SELECT status FROM product_revisions WHERE id=$1',
        [second.revisionId])).rows[0].status, 'rejected');
    } finally {
      await app.close();
      await new Promise((resolve) => clamd.close(resolve));
      if (previousPort === undefined) delete process.env.CLAMD_PORT;
      else process.env.CLAMD_PORT = previousPort;
    }
  }));
