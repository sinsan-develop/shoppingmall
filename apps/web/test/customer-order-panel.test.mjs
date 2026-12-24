import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CustomerOrderDetail, CustomerOrderListView, orderFailure } from
  '../app/account/customer/order-panel.tsx';
import { CustomerOrderFulfillmentView } from '../app/account/customer/order-fulfillment.tsx';

const sellerId = '7270f50f-b21f-493c-8ddc-4aab7ca65edb';
const line = { productId: 'p', optionId: 'o', productName: '햇마늘', optionName: '1kg',
  quantity: 2, remainingQuantity: 1, claimAvailableQuantity: 1 };
const fulfillment = { status: 'READY', expectedShipDate: '2026-12-24', delayedReason: null,
  customerMessage: null, carrier: null, trackingNumber: null, packedAt: null, shippedAt: null,
  updatedAt: '2026-12-23T07:00:00Z', events: [{ action: 'PAYMENT_CONFIRMED', status: 'READY',
    expectedShipDate: '2026-12-24', customerMessage: null, occurredAt: '2026-12-23T07:00:00Z' }] };
const order = { id: 'order-1', status: 'PAID', payableWon: 49000,
  expiresAt: '2026-12-23T07:15:00Z', paidAt: '2026-12-23T07:00:00Z',
  address: { recipientName: '가상고객', phone: '01012345678', postalCode: '12345',
    line1: '서울시 가상구 테스트로 1', line2: '가상 101호' },
  shipments: [{ id: 's1', key: `seller_direct:${sellerId}`, shippingMode: 'seller_direct',
    payableWon: 49000, lines: [line], fulfillment }] };
const detail = (value) => renderToStaticMarkup(createElement(CustomerOrderDetail,
  { order: value, onClaimCreated: () => {} }));
const shipment = (value) => renderToStaticMarkup(createElement(CustomerOrderFulfillmentView,
  { shipment: { id: 's1', fulfillment: { ...fulfillment, ...value } } }));

test('paid orders can be picked from a list without knowing the order number', () => {
  const item = { id: 'order-1', status: 'PAID', createdAt: '2026-12-22T15:30:00Z',
    paidAt: '2026-12-22T15:31:00Z', payableWon: 49000,
    productSummary: { productName: '햇마늘', optionName: '1kg', lineCount: 3 } };
  const view = (props) => renderToStaticMarkup(createElement(CustomerOrderListView, { items: [item],
    nextCursor: null, busy: false, message: '', onSelect: () => {}, onRefresh: () => {}, onMore: () => {}, ...props }));
  const html = view({ selectedId: 'order-1', nextCursor: 'more' });
  for (const text of ['햇마늘 · 1kg 외 2개 품목', '49,000원', '2026. 12. 23.', 'aria-pressed="true"',
    '이전 주문 더 보기']) assert.ok(html.includes(text), text);
  assert.match(view({ items: [] }), /결제를 마친 주문이 없습니다/);
  assert.doesNotMatch(view({ items: [], busy: true }), /결제를 마친 주문이 없습니다/);
  assert.doesNotMatch(view({ items: [], message: '실패' }), /결제를 마친 주문이 없습니다/);
});

test('products, quantities and the delivery address show before shipment', () => {
  const html = detail(order);
  for (const text of ['햇마늘', '1kg', '2개', '환불 1개', '남은 수량 1개', '가상고객',
    '서울시 가상구 테스트로 1', '판매자 직접 발송']) assert.ok(html.includes(text), text);
  assert.equal(html.includes('01012345678'), false);
  assert.equal(html.includes(sellerId), false);
  assert.doesNotMatch(html, /만료 시각|결제 기한/);
  const joint = detail({ ...order, shipments: [{ ...order.shipments[0], key: 'owool_fulfillment',
    shippingMode: 'owool_fulfillment' }] });
  assert.match(joint, /어울몰 발송/);
  assert.doesNotMatch(joint, /owool_fulfillment/);
});

test('unpaid and expired orders say what happened to the payment', () => {
  const waiting = { ...order.shipments[0], fulfillment: { ...fulfillment, status: 'PAYMENT_PENDING',
    expectedShipDate: null, events: [] } };
  const pending = detail({ ...order, status: 'PENDING_PAYMENT', paidAt: null, shipments: [waiting] });
  assert.match(pending, /결제대기/);
  assert.match(pending, /결제 기한 2026\. 12\. 23\./);
  assert.match(pending, /결제 확인 후 출고 정보가 표시됩니다/);
  const expired = detail({ ...order, status: 'EXPIRED', paidAt: null, shipments: [waiting] });
  assert.match(expired, /기한 만료/);
  assert.match(expired, /햇마늘/);
  assert.doesNotMatch(expired, /배송 진행|PAYMENT_PENDING/);
});

test('every status and history step is Korean with the time it happened', () => {
  const statuses = { READY: '출고 준비', PACKING: '포장 중', DELAYED: '출고 지연', SHIPPED: '출고 완료', CANCELLED: '취소됨' };
  for (const [status, label] of Object.entries(statuses)) {
    const html = shipment({ status });
    assert.ok(html.includes(label), label);
    assert.equal(html.includes(status), false, status);
  }
  const actions = { PAYMENT_CONFIRMED: '결제 확인', START_PACKING: '포장 시작', REPORT_DELAY: '출고 지연 안내',
    RESUME_PACKING: '포장 재개', MARK_SHIPPED: '출고 처리', ADMIN_CORRECT: '배송 정보 정정', REFUND_CANCELLED: '취소 처리' };
  for (const [action, label] of Object.entries(actions)) {
    const html = shipment({ events: [{ ...fulfillment.events[0], action }] });
    assert.ok(html.includes(label), label);
    assert.equal(html.includes(action), false, action);
    assert.match(html, /2026\. 12\. 23\. 오후 4:00/);
  }
  assert.doesNotMatch(shipment({ status: 'NEW_CODE' }), /NEW_CODE/);
});

test('the expected date gives way once shipped or cancelled', () => {
  const shipped = shipment({ status: 'SHIPPED', shippedAt: '2026-12-24T01:00:00Z', events: [] });
  assert.match(shipped, /출고일 2026\. 12\. 24\./);
  assert.doesNotMatch(shipped, /예상일/);
  assert.doesNotMatch(shipment({ status: 'CANCELLED', events: [] }), /예상일/);
  assert.match(shipment({}), /잠정 예상일 2026-12-24/);
});

test('an order whose bundles are all cancelled is not presented as an active payment', () => {
  const html = detail({ ...order, shipments: [{ ...order.shipments[0],
    fulfillment: { ...fulfillment, status: 'CANCELLED', events: [] } }] });
  assert.match(html, /전체 취소/);
});

test('lookup failures tell the customer what to do next', () => {
  assert.match(orderFailure(400), /주문 번호 형식/);
  for (const status of [401, 403]) assert.match(orderFailure(status), /다시 로그인/);
  assert.match(orderFailure(404), /본인 주문을 찾을 수 없습니다/);
  assert.match(orderFailure(503), /잠시 후 다시/);
});

test('a late response never writes into the number field the customer is typing in', () => {
  const source = readFileSync(new URL('../app/account/customer/order-panel.tsx', import.meta.url), 'utf8');
  const show = source.slice(source.indexOf('async function show('), source.indexOf('useEffect(() => {'));
  assert.match(show, /setOrder\(found\)/);
  assert.doesNotMatch(show, /setOrderId/);
  assert.match(source, /onSelect=\{\(id\) => \{[^}]*setOrderId\(id\)/);
});
