import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import { ImageQuarantine } from '../src/catalog/image-quarantine.ts';
import { ProductDrafts } from '../src/catalog/product-drafts.ts';
import { addClaimEvidence } from '../src/support/claims.ts';
import { addReviewImage } from '../src/support/reviews.ts';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
const [accountId, sellerId, targetId, revisionId, imageId] = Array.from({ length: 5 }, () => randomUUID());
const seller = { accountId, role: 'seller', sellerId };
const support = { customerAccountId: accountId, idempotencyKey: randomUUID(), bytes: png, mimeType: 'image/png' };

// failAt에서 실패한다. lost면 연결이 끊긴 것이라 그 뒤의 ROLLBACK도 실패한다
function failingPool(answers, failAt, lost) {
  let closed = false;
  const sent = [];
  const client = {
    async query(sql) {
      sent.push(sql);
      if (closed) throw new Error('connection closed');
      if (failAt.test(sql)) { closed = lost; throw new Error('original failure'); }
      const rows = answers.find(([pattern]) => pattern.test(sql))?.[1] ?? [{ id: randomUUID() }];
      return { rows, rowCount: rows.length };
    },
    release() {},
  };
  const pool = new Pool();
  pool.connect = async () => client;
  return { pool, client, sent };
}

const draft = [/FOR UPDATE OF r$/, [{ seller_id: sellerId, status: 'draft' }]];
const writes = {
  'product image upload': { record: /INSERT INTO audit_events/, run: (pool, store) =>
    new ProductDrafts(pool).addImage(seller, targetId, revisionId, 'detail', png, 'image/png', store),
  answers: () => [draft, [/count\(\*\)/, [{ total: 0 }]]] },
  'product revision copy': { record: /INSERT INTO audit_events/, run: (pool, store) =>
    new ProductDrafts(pool).createRevision(seller, targetId, store),
  answers: (key) => [[/FOR UPDATE OF p,pub,r/, [{ seller_id: sellerId, revision_id: revisionId }]],
    [/SELECT 1 FROM product_revisions/, []], [/next_version/, [{ next_version: 2 }]],
    [/SELECT object_key/, [{ object_key: key, purpose: 'thumbnail', display_order: 0 },
      { object_key: key, purpose: 'detail', display_order: 1 }]]] },
  'claim evidence upload': { record: /INSERT INTO support_claim_events/, run: (pool, store) =>
    addClaimEvidence(pool, { ...support, claimId: targetId, store }),
  answers: () => [[/FOR UPDATE/, [{ status: 'REQUESTED' }]], [/idempotency_key=\$2/, []],
    [/count\(\*\)/, [{ n: 0 }]]] },
  'review image upload': { record: /INSERT INTO support_review_events/, run: (pool, store) =>
    addReviewImage(pool, { ...support, reviewId: targetId, store }),
  answers: () => [[/FOR UPDATE/, [{ id: targetId, status: 'PENDING', version: 1, rating: 5, body: '시험' }]],
    [/FROM support_review_events/, []], [/count\(\*\)/, [{ n: 0 }]]] },
};

async function withStore(run) {
  const root = await mkdtemp(join(tmpdir(), 'shoppingmall-upload-rollback-'));
  try {
    const store = new ImageQuarantine(root);
    const { objectKey } = await store.put(png, 'image/png');
    await run(store, objectKey, () => readdir(join(root, 'quarantine')));
  } finally { await rm(root, { recursive: true, force: true }); }
}

for (const [name, { record, run, answers }] of Object.entries(writes)) {
  for (const [when, failAt, lost, kept] of [
    ['the connection is lost before COMMIT', record, true, false],
    ['COMMIT is refused', /^COMMIT$/, false, false],
    // 저장됐는지 알 수 없으므로 지우지 않는다. 저장됐다면 파일만 없는 자료가 된다
    ['the connection is lost during COMMIT', /^COMMIT$/, true, true],
  ]) {
    test(`${name} ${kept ? 'keeps' : 'removes'} its new files when ${when}`, () =>
      withStore(async (store, objectKey, files) => {
        const { pool, sent } = failingPool(answers(objectKey), failAt, lost);
        const error = await run(pool, store).catch((reason) => reason);
        const left = await files();
        assert.ok(left.includes(objectKey.slice('quarantine/'.length)));
        assert.equal(left.length > 1, kept);
        assert.equal(error.message, 'original failure');
        assert.equal(sent.at(-1), 'ROLLBACK');
      }));
  }
}

for (const [when, failAt, lost] of [
  ['the connection is lost before COMMIT', /INSERT INTO audit_events/, true],
  ['COMMIT is refused', /^COMMIT$/, false],
  ['the connection is lost during COMMIT', /^COMMIT$/, true],
]) {
  test(`product image removal puts the file back when ${when}`, () =>
    withStore(async (store, objectKey) => {
      const { pool, sent } = failingPool([draft, [/SELECT object_key/, [{ object_key: objectKey }]]], failAt, lost);
      const error = await new ProductDrafts(pool).removeImage(seller, targetId, revisionId, imageId, store)
        .catch((reason) => reason);
      assert.ok((await store.read(objectKey)).length);
      assert.equal(error.message, 'original failure');
      assert.equal(sent.at(-1), 'ROLLBACK');
    }));
}

test("claim evidence upload removes its new file and leaves the caller's transaction to the caller", () =>
  withStore(async (store, objectKey, files) => {
    const { record, answers } = writes['claim evidence upload'];
    const { client, sent } = failingPool(answers(), record, false);
    await assert.rejects(addClaimEvidence(client, { ...support, claimId: targetId, store }), /original failure/);
    assert.deepEqual(await files(), [objectKey.slice('quarantine/'.length)]);
    assert.ok(!sent.some((sql) => /^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)));
  }));
