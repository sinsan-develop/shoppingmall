import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { HomeRepository } from '../src/home/repository.ts';

test('preview tells a hidden menu with a broken link apart from one that is only hidden', async () => {
  const [hidden, broken, productId] = [randomUUID(), randomUUID(), randomUUID()];
  const menu = (id, target) => ({ id, label: '메뉴', displayOrder: 0, visible: false, target });
  const payload = { menu: [menu(hidden, { type: 'catalog' }), menu(broken, { type: 'product', id: productId })],
    events: [], recommendations: [productId] };
  const pool = { async query(sql) {
    if (sql.includes('FROM home_content_draft')) return { rows: [{ version: 1, payload }] };
    if (sql.includes('r.product_id AS "productId"')) return { rows: [{ productId, title: '지난 딸기' }] };
    return { rows: [] };
  } };
  assert.deepEqual((await new HomeRepository(pool).preview()).excluded, [
    { kind: 'recommendation', id: productId, reason: 'not_sellable', title: '지난 딸기' },
    { kind: 'menu', id: hidden, reason: 'hidden' },
    { kind: 'menu', id: broken, reason: 'hidden_invalid_target' },
  ]);
});
