import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AddressPanel, addressAttempt, addressFailure } from '../app/account/customer/address-panel.tsx';
import { initialAddressId } from '../app/cart/page.tsx';

const item = { id: 'a1', label: '집', recipientName: '가상고객', phone: '010-0000-1234',
  postalCode: '00000', line1: '가상 주소', line2: '101호', isDefault: true };

test('each saved address offers its own edit and delete and keeps the phone masked', () => {
  const html = renderToStaticMarkup(createElement(AddressPanel, { apiOrigin: 'http://api.test',
    initialAddresses: [item, { ...item, id: 'a2', label: '회사', isDefault: false }] }));
  for (const label of ['집 수정', '집 삭제', '회사 수정', '회사 삭제'])
    assert.ok(html.includes(`aria-label="${label}"`), label);
  assert.match(html, /집 · 기본/);
  assert.match(html, /\*\*\*-\*\*\*-1234/);
  assert.doesNotMatch(html, /010-0000/);
  assert.match(html, /배송지 저장/);
  assert.match(renderToStaticMarkup(createElement(AddressPanel, { apiOrigin: 'http://api.test',
    initialAddresses: [] })), /저장된 배송지가 없습니다/);
});

test('retrying the same address reuses its request id; different content gets a new one', () => {
  let count = 0;
  const createId = () => `request-${++count}`;
  const first = addressAttempt(undefined, 'same', createId);
  assert.equal(addressAttempt(first, 'same', createId).requestId, first.requestId);
  assert.notEqual(addressAttempt(first, 'changed', createId).requestId, first.requestId);
});

test('failures tell an ended sign-in and a removed address from invalid input', () => {
  assert.match(addressFailure(401), /로그인/);
  assert.match(addressFailure(404), /이미 삭제된 배송지/);
  assert.match(addressFailure(400), /입력값을 확인/);
  assert.doesNotMatch(addressFailure(503), /입력값/);
});

test('checkout starts from the default address and drops a choice that no longer exists', () => {
  const found = [{ id: 'a2', label: '회사' }, { id: 'a1', label: '집', isDefault: true }];
  assert.equal(initialAddressId(found, ''), 'a1');
  assert.equal(initialAddressId(found, 'a2'), 'a2');
  assert.equal(initialAddressId(found, 'removed'), 'a1');
  assert.equal(initialAddressId([found[0]], ''), 'a2');
  assert.equal(initialAddressId([], 'a1'), '');
});
