import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fetchPaidOrder, fetchPaidOrders, PaidOrderHistoryView } from '../app/cart/paid-order-history.tsx';

test('history loads from the owned-order API without browser order storage', async () => {
  const page = { items: [{ id: 'previous-order' }], nextCursor: 'next+/=' };
  const found = await fetchPaidOrders('http://127.0.0.1:9092', 'cursor+/=', async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/customer/checkout/orders');
    assert.equal(parsed.searchParams.get('status'), 'PAID');
    assert.equal(parsed.searchParams.get('cursor'), 'cursor+/=');
    assert.equal(options.credentials, 'include');
    assert.equal(options.cache, 'no-store');
    return Response.json(page);
  });
  assert.deepEqual(found, page);
  for (const status of [401, 403, 503]) await assert.rejects(() =>
    fetchPaidOrders('http://127.0.0.1:9092', undefined, async () => Response.json({}, { status })));
});

test('history offers keyboard buttons, stable order identifiers, paging and empty state', () => {
  const props = { items: [{ id: 'previous-order', status: 'PAID',
    createdAt: '2026-10-05T00:00:00Z', paidAt: '2026-10-05T00:01:00Z', payableWon: 12000,
    productSummary: { productName: '고추', optionName: '500g', lineCount: 2 } }],
    nextCursor: 'more', busy: false, message: '', selectedId: 'previous-order',
    onSelect: () => {}, onRefresh: () => {}, onMore: () => {} };
  const html = renderToStaticMarkup(createElement(PaidOrderHistoryView, props));
  for (const text of ['이전 결제완료 주문', '고추', '500g', '12,000원', '취소·환불 확인',
    '이전 주문 더 보기', 'aria-pressed="true"']) assert.ok(html.includes(text), text);
  assert.match(renderToStaticMarkup(createElement(PaidOrderHistoryView,
    { ...props, items: [], nextCursor: null })), /결제완료 주문이 없습니다/);
});

test('a failed selection says what happened', async () => {
  const base = 'http://127.0.0.1:9092';
  for (const [status, message] of [[401, /로그아웃한 뒤 구매자 역할로 다시 로그인해 주세요/], [403, /로그아웃한 뒤 구매자 역할로 다시 로그인해 주세요/],
    [404, /본인 주문을 다시 확인해 주세요/], [503, /주문을 열지 못했습니다\. 잠시 뒤 다시 선택해 주세요/]])
    await assert.rejects(() => fetchPaidOrder(base, 'order-1', async () => Response.json({}, { status })), message);
  for (const body of [{ id: 'order-1', status: 'PENDING_PAYMENT' }, { id: 'order-2', status: 'PAID' }])
    await assert.rejects(() => fetchPaidOrder(base, 'order-1', async () => Response.json(body)), /결제완료 주문을 다시 선택해 주세요/);
  const order = { id: 'order-1', status: 'PAID' };
  assert.deepEqual(await fetchPaidOrder(base, 'order-1', async (url, options) => {
    assert.equal(new URL(url).pathname, '/customer/checkout/orders/order-1');
    assert.equal(options.credentials, 'include');
    return Response.json(order);
  }), order);
});

test('a failure appears next to the pressed button and busy buttons keep keyboard focus', () => {
  const item = (id) => ({ id, status: 'PAID', createdAt: '2026-10-05T00:00:00Z', paidAt: '2026-10-05T00:01:00Z',
    payableWon: 12000, productSummary: { productName: id, optionName: '기본', lineCount: 1 } });
  const render = (over) => renderToStaticMarkup(createElement(PaidOrderHistoryView, { items: [item('one'), item('two')],
    nextCursor: 'more', busy: false, message: '실패 안내', onSelect: () => {}, onRefresh: () => {}, onMore: () => {}, ...over }));
  const order = (html) => ['주문 목록 새로고침', '주문 one', '주문 two', '이전 주문 더 보기', '실패 안내']
    .sort((a, b) => html.indexOf(a) - html.indexOf(b));
  assert.deepEqual(order(render({ messageAt: 'refresh' })).slice(0, 2), ['주문 목록 새로고침', '실패 안내']);
  assert.deepEqual(order(render({ messageAt: 'one' })).slice(1, 3), ['주문 one', '실패 안내']);
  assert.deepEqual(order(render({ messageAt: 'more' })).slice(3), ['이전 주문 더 보기', '실패 안내']);
  for (const at of ['refresh', 'one', 'more']) assert.equal(render({ messageAt: at }).match(/role="alert"/g).length, 1);
  const busy = render({ busy: true, message: '' });
  assert.doesNotMatch(busy, / disabled=/);
  assert.equal(busy.match(/aria-disabled="true"/g).length, 4);
});
