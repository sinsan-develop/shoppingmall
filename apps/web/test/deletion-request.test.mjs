import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeletionRequestStatus, deletionFailure } from '../app/account/customer/deletion-request-panel.tsx';
import { AdminDeletionRequestsView } from '../app/account/admin/deletion-requests/page.tsx';
import { AccountRoleLinks } from '../app/account/page.tsx';

test('a received request replaces the button with its date and a not-deleted notice', () => {
  const html = renderToStaticMarkup(createElement(DeletionRequestStatus,
    { request: { status: 'requested', requestedAt: '2026-12-22T15:30:00.000Z' } }));
  assert.match(html, /탈퇴 요청이 접수되어 있습니다/);
  assert.match(html, /2026\. 12\. 23\./);
  assert.match(html, /아직 삭제되지 않았습니다/);
  assert.doesNotMatch(html, /<button/);
});

test('an ended sign-in asks to sign in again', () => {
  assert.match(deletionFailure(401), /다시 로그인/);
  assert.match(deletionFailure(503), /잠시 후 다시 시도/);
});

test('an admin sees the waiting requests, that the page is read-only, and paging only when needed', () => {
  const item = { id: 'r1', accountId: 'account-1', contacts: ['qa***@example.invalid', '카카오 계정'],
    status: 'requested', requestedAt: '2026-12-22T15:30:00.000Z' };
  const view = (data) => renderToStaticMarkup(createElement(AdminDeletionRequestsView,
    { data, page: 1, busy: false, onPage() {} }));
  const html = view({ total: 1, pageSize: 50, items: [item] });
  for (const text of ['account-1', 'qa***@example.invalid', '카카오 계정', '2026. 12. 23.', '조회만', '1건'])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /<button/);
  assert.match(view({ total: 51, pageSize: 50, items: [item] }), /다음/);
  assert.match(view({ total: 0, pageSize: 50, items: [] }), /접수된 탈퇴 요청이 없습니다/);
});

test('only the admin menu links to the deletion requests', () => {
  const menu = (role) => renderToStaticMarkup(createElement(AccountRoleLinks, { role }));
  assert.match(menu('admin'), /\/account\/admin\/deletion-requests/);
  assert.doesNotMatch(menu('customer') + menu('seller'), /deletion-requests/);
});
