import assert from 'node:assert/strict';
import test from 'node:test';
import { showHashTarget } from '../app/account/admin/hash-target.ts';

test('a linked item is brought into view and focused once its list exists', () => {
  const calls = [];
  const item = { tabIndex: 0, scrollIntoView: (options) => calls.push(['scroll', options]),
    focus: (options) => calls.push(['focus', options]) };
  const root = { getElementById: (id) => id === 'sale-stop-1' ? item : null };
  assert.equal(showHashTarget('#sale-stop-1', root), true);
  assert.equal(item.tabIndex, -1);
  assert.deepEqual(calls, [['scroll', { block: 'start' }], ['focus', { preventScroll: true }]]);
});

test('no link target or an item no longer in the list leaves the page as it is', () => {
  const root = { getElementById: () => null };
  assert.equal(showHashTarget('', root), false);
  assert.equal(showHashTarget('#stock-gone', root), false);
});
