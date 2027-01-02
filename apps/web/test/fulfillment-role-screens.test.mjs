import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const sellerItem = {
  shipmentOrderId: 'shipment-seller-1', status: 'READY', version: 3,
  paidAt: '2026-10-05T00:00:00Z', expectedShipDate: '2026-10-08',
  recipientName: '받는 분', phone: '010-****-1234', carrierCode: null,
  carrierName: null, trackingNumber: null,
};

const sellerDetail = {
  shipmentOrderId: sellerItem.shipmentOrderId, status: sellerItem.status,
  version: sellerItem.version, paidAt: sellerItem.paidAt,
  expectedShipDate: sellerItem.expectedShipDate, carrierCode: null,
  carrierName: null, trackingNumber: null,
  customerMessage: null,
  amounts: { goodsWon: 12000, shippingWon: 3000, payableWon: 15000 },
  address: { recipientName: '실제 받는 분', phone: '010-9876-5432',
    postalCode: '00000', line1: '경남 진주시', line2: '상세 주소' },
  lines: [{ id: 'line-1', productName: '<img src=x onerror=alert(1)>',
    optionName: '500g', quantity: 1 }],
};

const adminItem = {
  ...sellerItem,
  recipientName: '홍길동', phone: '010-1234-5678',
  fulfillmentSeller: { id: 'seller-a', displayName: '농가 A' },
  categories: ['채소'],
};

const adminDetail = {
  ...sellerDetail,
  ...adminItem,
  events: [{
    action: 'ADMIN_CORRECT', fromStatus: 'READY', toStatus: 'DELAYED',
    reason: '출고일 정정', customerMessage: '하루 늦게 발송합니다',
    before: { status: 'READY', expectedShipDate: '2026-10-08', carrierCode: null,
      trackingNumber: null },
    after: { status: 'DELAYED', expectedShipDate: '2026-10-09', carrierCode: null,
      trackingNumber: null },
    occurredAt: '2026-10-06T00:00:00Z',
  }],
};

function sellerProps(overrides = {}) {
  return {
    items: [sellerItem], selected: sellerDetail, statusFilter: 'READY',
    busy: false, error: '', message: '', onFilter: () => {}, onSelect: () => {},
    onTransition: () => {}, ...overrides,
  };
}

function adminProps(overrides = {}) {
  return {
    setting: { owoolSellerId: 'seller-a', owoolSellerDisplayName: '공동출고 농가', version: 2,
      updatedAt: '2026-10-06T00:00:00Z' },
    items: [adminItem], selected: adminDetail, statusFilter: 'DELAYED',
    sellerFilter: 'seller-a', busy: false, error: '', message: '',
    onSaveSetting: () => {}, onFilter: () => {}, onSelect: () => {},
    onCorrect: () => {}, ...overrides,
  };
}

test('seller detail exposes the recipient name and phone needed for shipping', async () => {
  const { SellerFulfillmentView } =
    await import('../app/account/seller/orders/page.tsx');
  const html = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ items: [], selected: sellerDetail })));

  assert.match(html, /실제 받는 분/);
  assert.match(html, /010-9876-5432/);
  assert.doesNotMatch(html, /undefined/);
});

test('seller shipped detail exposes the saved carrier and tracking number', async () => {
  const { SellerFulfillmentView } =
    await import('../app/account/seller/orders/page.tsx');
  const html = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ selected: { ...sellerDetail, status: 'SHIPPED',
      carrierCode: 'hanjin', trackingNumber: 'TRACK123' } })));

  assert.match(html, /택배사 한진택배</);
  assert.match(html, /운송장 TRACK123/);
});

test('carrier names replace stored codes and keep an unknown code visible', async () => {
  const { SellerFulfillmentView } =
    await import('../app/account/seller/orders/page.tsx');
  for (const [carrierCode, carrierName, expected] of [['cj_logistics', null, 'CJ대한통운'],
    ['korea_post', null, '우체국택배'], ['lotte', null, '롯데택배'], ['other', '지역 택배', '기타 · 지역 택배'],
    ['new_carrier', null, 'new_carrier']]) {
    const html = renderToStaticMarkup(createElement(SellerFulfillmentView, sellerProps({
      selected: { ...sellerDetail, status: 'SHIPPED', carrierCode, carrierName, trackingNumber: 'T1' } })));
    assert.ok(html.includes(`<p>택배사 ${expected}</p>`), expected);
  }
});

test('a blocked save names the refund and otherwise keeps the general notice', async () => {
  const { fulfillmentConflictMessage } = await import('../app/account/fulfillment-ui.ts');
  assert.match(await fulfillmentConflictMessage(Response.json(
    { status: 'fulfillment_conflict', reason: 'Refund in progress' }, { status: 409 })), /환불이 진행 중/);
  for (const response of [Response.json({ status: 'fulfillment_conflict' }, { status: 409 }),
    Response.json({ reason: 'Something new' }, { status: 409 }), new Response('', { status: 409 })])
    assert.equal(await fulfillmentConflictMessage(response),
      '다른 처리로 상태가 변경되어 최신 정보를 다시 불러왔습니다');
  for (const path of ['../app/account/seller/orders/page.tsx', '../app/account/admin/fulfillment/page.tsx'])
    assert.match(readFileSync(new URL(path, import.meta.url), 'utf8'), /fulfillmentConflictMessage\(response\)/);
});

test('admin sees no correction form for a cancelled shipment', async () => {
  const { AdminFulfillmentView } =
    await import('../app/account/admin/fulfillment/page.tsx');
  const html = renderToStaticMarkup(createElement(AdminFulfillmentView,
    adminProps({ selected: { ...adminDetail, status: 'CANCELLED' } })));
  assert.match(html, /취소된 발송 주문은 정정할 수 없습니다/);
  assert.doesNotMatch(html, /name="correctedStatus"|정정 저장/);
  assert.match(html, /사건 이력/);
});

test('admin setting date and event time follow Korean time', async () => {
  const { AdminFulfillmentView } =
    await import('../app/account/admin/fulfillment/page.tsx');
  const occurredAt = '2026-10-06T16:30:00Z';
  const html = renderToStaticMarkup(createElement(AdminFulfillmentView, adminProps({
    setting: { owoolSellerId: 'seller-a', version: 2, updatedAt: '2026-10-06T16:00:00.000Z' },
    selected: { ...adminDetail, events: [{ ...adminDetail.events[0], occurredAt }] } })));
  assert.match(html, /최종 변경일 2026-10-07/);
  assert.match(html, /사건 시각 2026\. 10\. 7\./);
  assert.match(html, /1:30/);
});

test('seller and admin lists expose cursor pagination without duplicate append', async () => {
  const { SellerFulfillmentView } =
    await import('../app/account/seller/orders/page.tsx');
  const { AdminFulfillmentView } =
    await import('../app/account/admin/fulfillment/page.tsx');
  const seller = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ nextCursor: 'seller-next', onLoadMore: () => {} })));
  const admin = renderToStaticMarkup(createElement(AdminFulfillmentView,
    adminProps({ nextCursor: 'admin-next', onLoadMore: () => {} })));

  assert.match(seller, /더보기/);
  assert.match(admin, /더보기/);

  const { appendUniqueFulfillments } = await import('../app/account/fulfillment-ui.ts');
  assert.deepEqual(appendUniqueFulfillments(
    [{ shipmentOrderId: 'a' }, { shipmentOrderId: 'b' }],
    [{ shipmentOrderId: 'b' }, { shipmentOrderId: 'c' }],
  ).map((item) => item.shipmentOrderId), ['a', 'b', 'c']);
});

test('admin non-shipped correction explicitly clears every carrier field', async () => {
  const { buildAdminCorrection } =
    await import('../app/account/admin/fulfillment/page.tsx');
  assert.deepEqual(buildAdminCorrection({
    status: 'READY', expectedShipDate: '2026-10-09', carrierCode: 'hanjin',
    carrierName: null, trackingNumber: 'OLD123',
  }), {
    status: 'READY', expectedShipDate: '2026-10-09', carrierCode: null,
    carrierName: null, trackingNumber: null,
  });
  assert.deepEqual(buildAdminCorrection({
    status: 'SHIPPED', expectedShipDate: '2026-10-09', carrierCode: 'other',
    carrierName: '지역 택배', trackingNumber: 'SHIP123',
  }), {
    status: 'SHIPPED', expectedShipDate: '2026-10-09', carrierCode: 'other',
    carrierName: '지역 택배', trackingNumber: 'SHIP123',
  });
});

test('admin screen includes paid-date filters and current pooled seller metadata', async () => {
  const { AdminFulfillmentView } =
    await import('../app/account/admin/fulfillment/page.tsx');
  const html = renderToStaticMarkup(createElement(AdminFulfillmentView,
    adminProps({ items: [], selected: null, fromFilter: '2026-10-01', toFilter: '2026-10-06' })));

  for (const expected of ['결제 시작일', '결제 종료일', 'name="fromFilter"',
    'name="toFilter"', '공동출고 농가', '2026-10-06']) assert.match(html, new RegExp(expected));
});

test('idempotency keys survive reload failures and errors distinguish input from unknown outcome', async () => {
  const { shouldReleaseFulfillmentKey, fulfillmentFailureMessage } =
    await import('../app/account/fulfillment-ui.ts');

  assert.equal(shouldReleaseFulfillmentKey('reload', false), false);
  assert.equal(shouldReleaseFulfillmentKey('reload', true), true);
  assert.equal(shouldReleaseFulfillmentKey('error', false, 400), true);
  assert.equal(shouldReleaseFulfillmentKey('error', false, 422), true);
  assert.equal(shouldReleaseFulfillmentKey('error', false, 500), false);
  assert.equal(shouldReleaseFulfillmentKey('error', false), false);
  assert.match(fulfillmentFailureMessage(422), /입력/);
  assert.match(fulfillmentFailureMessage(500), /처리 결과를 확인할 수 없습니다/);
  assert.match(fulfillmentFailureMessage(undefined), /처리 결과를 확인할 수 없습니다/);
});

test('pooled seller input remounts from the authoritative setting after a 409 reload', async () => {
  const { AdminFulfillmentView } =
    await import('../app/account/admin/fulfillment/page.tsx');

  function findPooledSellerInput(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.type === 'input' && node.props?.name === 'owoolSellerId') return node;
    const children = Array.isArray(node.props?.children)
      ? node.props.children : [node.props?.children];
    for (const child of children) {
      const found = findPooledSellerInput(child);
      if (found) return found;
    }
    return null;
  }

  const oldInput = findPooledSellerInput(AdminFulfillmentView(adminProps({
    setting: { owoolSellerId: 'seller-old', owoolSellerDisplayName: '이전 판매자', version: 2 },
  })));
  const latestInput = findPooledSellerInput(AdminFulfillmentView(adminProps({
    setting: { owoolSellerId: 'seller-latest', owoolSellerDisplayName: '최신 판매자', version: 3 },
  })));

  assert.ok(oldInput && latestInput);
  assert.equal(oldInput.props.defaultValue, 'seller-old');
  assert.equal(latestInput.props.defaultValue, 'seller-latest');
  assert.notEqual(oldInput.key, latestInput.key);
  assert.equal(latestInput.key, '3:seller-latest');
});

test('customer order lookup ignores a late response from an older request', async () => {
  const { createLatestRequestGuard } =
    await import('../app/account/fulfillment-ui.ts');
  const guard = createLatestRequestGuard();
  const first = guard.begin();
  const second = guard.begin();

  assert.equal(guard.isLatest(first), false);
  assert.equal(guard.isLatest(second), true);
});

test('fulfillment UI reloads authoritative state after success or 409 and uses fixed generic carrier URLs', async () => {
  const { fulfillmentSaveDisposition, carrierTrackingUrl } =
    await import('../app/account/fulfillment-ui.ts');

  assert.equal(fulfillmentSaveDisposition(200), 'reload');
  assert.equal(fulfillmentSaveDisposition(409), 'reload');
  assert.equal(fulfillmentSaveDisposition(403), 'unauthorized');
  assert.equal(fulfillmentSaveDisposition(500), 'error');
  assert.equal(carrierTrackingUrl('cj_logistics'),
    'https://www.cjlogistics.com/ko/tool/parcel/tracking');
  assert.equal(carrierTrackingUrl('korea_post'),
    'https://www.koreapost.go.kr/kpost/subIndex/138.do');
  assert.equal(carrierTrackingUrl('hanjin'),
    'https://hanjin.com/kor/CMS/DeliveryMgr/WaybillSch.do?mCode=MN038');
  assert.equal(carrierTrackingUrl('lotte'),
    'https://lotteglogis.com/home/reservation/tracking/index');
  assert.equal(carrierTrackingUrl('other'), null);
});

test('seller fulfillment screen is private and covers filters, states, and transition forms', async () => {
  const { default: SellerFulfillmentPage, SellerFulfillmentView } =
    await import('../app/account/seller/orders/page.tsx');

  assert.match(renderToStaticMarkup(createElement(SellerFulfillmentPage)),
    /판매자 권한 확인 중/);

  const ready = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps()));
  const packing = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ selected: { ...sellerDetail, status: 'PACKING' } })));
  const delayed = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ selected: { ...sellerDetail, status: 'DELAYED' } })));
  const all = `${ready}${packing}${delayed}`;

  for (const label of ['판매자 주문 출고', '상태', '전체', 'READY', 'PACKING',
    'DELAYED', 'SHIPPED', '잠정 예상일', '휴무일 미반영', '포장 시작',
    '지연 등록', '출고 처리', '지연 사유', '고객 안내', '택배사', '운송장'])
    assert.match(all, new RegExp(label));
  assert.match(all, /name="trackingNumber"/);
  assert.match(all, /maxLength="50"/);
  assert.match(all, /pattern="\[A-Za-z0-9-\]\+"/);
  assert.match(all, /name="customerMessage"/);
  assert.match(all, /class="[^"]*(shell|account-card|primary-button)/);
  assert.match(all, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(all, /<img[^>]+onerror=/);

  assert.match(renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ items: [], selected: null }))), /처리할 발송 주문이 없습니다/);
  assert.match(renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ error: '출고 목록을 불러오지 못했습니다' }))),
  /출고 목록을 불러오지 못했습니다/);
  const saving = renderToStaticMarkup(createElement(SellerFulfillmentView,
    sellerProps({ busy: true })));
  assert.match(saving, /저장 중/);
  assert.match(saving, /disabled/);
});

test('admin fulfillment screen is private and covers singleton, filters, events, and corrections', async () => {
  const { default: AdminFulfillmentPage, AdminFulfillmentView } =
    await import('../app/account/admin/fulfillment/page.tsx');

  assert.match(renderToStaticMarkup(createElement(AdminFulfillmentPage)),
    /운영자 권한 확인 중/);
  const html = renderToStaticMarkup(createElement(AdminFulfillmentView, adminProps()));
  for (const label of ['출고 운영 관리', '공동출고 담당 판매자', '설정 버전', '상태',
    '담당 판매자', '사건 이력', 'ADMIN_CORRECT', 'READY', 'DELAYED',
    '변경 전', '변경 후', '정정 사유', '고객 안내', '정정 저장'])
    assert.match(html, new RegExp(label));
  assert.match(html, /name="statusFilter"/);
  assert.match(html, /name="sellerFilter"/);
  assert.match(html, /name="correctionReason"/);
  assert.match(html, /name="customerMessage"/);
  assert.match(html, /class="[^"]*(shell|account-card|primary-button)/);

  const saving = renderToStaticMarkup(createElement(AdminFulfillmentView,
    adminProps({ busy: true })));
  assert.match(saving, /저장 중/);
  assert.match(saving, /disabled/);
});

test('customer order detail renders provisional dates, notices, and safe fixed tracking links', async () => {
  const { CustomerOrderFulfillmentView } =
    await import('../app/account/customer/order-fulfillment.tsx');
  const delayed = renderToStaticMarkup(createElement(CustomerOrderFulfillmentView, {
    shipment: {
      id: 'shipment-customer-1', status: 'PAID',
      fulfillment: {
        status: 'DELAYED', expectedShipDate: '2026-10-09',
        delayedReason: '수확 일정 변경',
        customerMessage: '<img src=x onerror=alert(1)> 하루 늦게 발송합니다',
        carrier: null, trackingNumber: null, packedAt: null, shippedAt: null,
        updatedAt: '2026-10-06T00:00:00Z',
        events: [{ action: 'ADMIN_CORRECT', status: 'DELAYED',
          expectedShipDate: '2026-10-09', customerMessage: '관리자가 출고일을 정정했습니다',
          occurredAt: '2026-10-06T00:00:00Z' }],
      },
    },
  }));
  const shipped = renderToStaticMarkup(createElement(CustomerOrderFulfillmentView, {
    shipment: {
      id: 'shipment-customer-2', status: 'PAID',
      fulfillment: {
        status: 'SHIPPED', expectedShipDate: '2026-10-08', delayedReason: null,
        customerMessage: null, carrier: { code: 'hanjin', displayName: '한진택배' },
        trackingNumber: 'TRACK123', packedAt: '2026-10-06T01:00:00Z',
        shippedAt: '2026-10-06T02:00:00Z', updatedAt: '2026-10-06T02:00:00Z',
        events: [],
      },
    },
  }));
  const all = `${delayed}${shipped}`;

  for (const label of ['배송 진행', '잠정 예상일', '휴무일 미반영', '출고 지연',
    '수확 일정 변경', '관리자가 출고일을 정정했습니다', '한진택배', 'TRACK123',
    '운송장 직접 입력', '공식 배송조회 페이지']) assert.match(all, new RegExp(label));
  assert.match(shipped,
    /href="https:\/\/hanjin\.com\/kor\/CMS\/DeliveryMgr\/WaybillSch\.do\?mCode=MN038"/);
  assert.match(shipped, /target="_blank"/);
  assert.match(shipped, /rel="noopener noreferrer"/);
  assert.match(all, /class="[^"]*(shell|account-card|secondary-button)/);
  assert.match(delayed, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(delayed, /<img[^>]+onerror=/);
});

test('account role menus retain Flat v2 links to fulfillment screens', async () => {
  const { AccountRoleLinks } = await import('../app/account/page.tsx');
  assert.equal(typeof AccountRoleLinks, 'function');

  const seller = renderToStaticMarkup(createElement(AccountRoleLinks, { role: 'seller' }));
  const admin = renderToStaticMarkup(createElement(AccountRoleLinks, { role: 'admin' }));
  const customer = renderToStaticMarkup(createElement(AccountRoleLinks, { role: 'customer' }));
  assert.match(seller, /href="\/account\/seller\/orders"/);
  assert.match(admin, /href="\/account\/admin\/fulfillment"/);
  assert.match(customer, /href="\/account\/customer"/);
  assert.match(`${seller}${admin}${customer}`,
    /class="[^"]*(account-card|primary-button|secondary-button)/);
});
