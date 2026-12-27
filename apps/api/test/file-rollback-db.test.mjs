import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { mock } from 'node:test';
import { Pool } from 'pg';
import { AuthRepository } from '../src/auth/repository.ts';
import { ImageQuarantine } from '../src/catalog/image-quarantine.ts';
import { ProductDrafts } from '../src/catalog/product-drafts.ts';
import { DatabaseService } from '../src/db/service.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');

// 실제 PostgreSQL 연결을 끊어, 이미지 자료와 파일이 어긋나지 않는지 본다
test('product image rows and files stay together when PostgreSQL drops the connection', {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'shoppingmall-upload-rollback-'));
  const store = new ImageQuarantine(root);
  const admin = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  const database = new DatabaseService();
  const pool = database.getPool();
  const logged = mock.method(console, 'error', () => {});
  const suffix = randomUUID().slice(0, 8);
  const one = async (sql, values) => (await admin.query(sql, values)).rows[0]?.id;
  let accountId; let groupId; let sellerId; let majorId; let minorId; let productId; let revisionId;

  // 다음 거래가 pattern에 맞는 명령을 보내기 직전, 또는 그 명령이 DB에서 끝난 직후 연결을 끊는다
  const connect = pool.connect.bind(pool);
  const dropNext = (pattern, after) => {
    pool.connect = async () => {
      pool.connect = connect;
      const client = await connect();
      const query = client.query.bind(client);
      const { pid } = (await query('SELECT pg_backend_pid() AS pid')).rows[0];
      client.query = async (sql, values) => {
        if (!pattern.test(sql)) return query(sql, values);
        if (after) await query(sql, values);
        const ended = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Connection stayed open')), 5000);
          client.once('end', () => { clearTimeout(timer); resolve(); });
        });
        await admin.query('SELECT pg_terminate_backend($1)', [pid]);
        await ended;
        return query(sql, values);
      };
      return client;
    };
  };
  const state = async () => ({
    rows: (await admin.query('SELECT object_key AS key FROM product_images WHERE revision_id=$1 ORDER BY key',
      [revisionId])).rows.map(({ key }) => key.slice('quarantine/'.length)),
    files: (await readdir(join(root, 'quarantine'))).sort(),
  });
  try {
    accountId = await new AuthRepository(admin).createCustomerAccount(
      `qa+${randomUUID()}@example.invalid`, 'test-only-password-12345');
    groupId = await one('INSERT INTO seller_categories(name) VALUES ($1) RETURNING id', [`qa-${suffix}-group`]);
    sellerId = await one('INSERT INTO sellers(category_id,display_name) VALUES ($1,$2) RETURNING id',
      [groupId, `qa-${suffix}`]);
    majorId = await one('INSERT INTO product_categories(name) VALUES ($1) RETURNING id', [`qa-${suffix}-major`]);
    minorId = await one('INSERT INTO product_categories(parent_id,name) VALUES ($1,$2) RETURNING id',
      [majorId, `qa-${suffix}-minor`]);
    const drafts = new ProductDrafts(pool);
    const seller = { accountId, role: 'seller', sellerId };
    ({ productId, revisionId } = await drafts.create(seller, { categoryId: minorId, title: '시험 고추',
      description: '가상 사진 시험', originLabel: '제한 없음', shippingMode: 'seller_direct',
      options: [{ name: '500g', priceWon: 23000 }] }));
    const add = () => drafts.addImage(seller, productId, revisionId, 'detail', png, 'image/png', store);
    const image = await add();
    const remove = () => drafts.removeImage(seller, productId, revisionId, image.id, store);
    const first = await state();
    assert.equal(first.rows.length, 1);
    assert.deepEqual(first.files, first.rows);

    dropNext(/INSERT INTO audit_events/);
    await assert.rejects(remove());
    assert.deepEqual(await state(), first);

    dropNext(/INSERT INTO audit_events/);
    await assert.rejects(add());
    assert.deepEqual(await state(), first);

    // DB에는 저장됐지만 답을 받지 못한 경우: 저장된 이미지의 파일이 남아 있어야 한다
    dropNext(/^COMMIT$/, true);
    await assert.rejects(add());
    const saved = await state();
    assert.equal(saved.rows.length, 2);
    assert.deepEqual(saved.files, saved.rows);

    // 삭제가 저장됐는데 답을 받지 못하면 쓰지 않는 파일만 남는다
    dropNext(/^COMMIT$/, true);
    await assert.rejects(remove());
    const removed = await state();
    assert.equal(removed.rows.length, 1);
    assert.deepEqual(removed.files, saved.files);
    assert.equal(pool.totalCount, pool.idleCount);
  } finally {
    logged.mock.restore();
    pool.connect = connect;
    if (accountId) await admin.query('DELETE FROM audit_events WHERE actor_account_id=$1', [accountId]);
    if (revisionId) {
      await admin.query('DELETE FROM product_images WHERE revision_id=$1', [revisionId]);
      await admin.query('DELETE FROM product_options WHERE revision_id=$1', [revisionId]);
      await admin.query('DELETE FROM product_revisions WHERE id=$1', [revisionId]);
    }
    if (productId) await admin.query('DELETE FROM products WHERE id=$1', [productId]);
    if (minorId) await admin.query('DELETE FROM product_categories WHERE id=$1', [minorId]);
    if (majorId) await admin.query('DELETE FROM product_categories WHERE id=$1', [majorId]);
    if (sellerId) await admin.query('DELETE FROM sellers WHERE id=$1', [sellerId]);
    if (groupId) await admin.query('DELETE FROM seller_categories WHERE id=$1', [groupId]);
    if (accountId) {
      await admin.query('DELETE FROM account_roles WHERE account_id=$1', [accountId]);
      await admin.query('DELETE FROM account_identities WHERE account_id=$1', [accountId]);
      await admin.query('DELETE FROM accounts WHERE id=$1', [accountId]);
    }
    await database.onModuleDestroy();
    await admin.end();
    await rm(root, { recursive: true, force: true });
  }
});
