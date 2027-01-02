import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

process.env.NEXT_PUBLIC_PAYMENT_MODE = 'mock';
process.env.NEXT_PUBLIC_ENABLE_PG_MOCK_BROWSER = '1';
const { default: CartPage, CartView, CustomerRefundView, adoptPendingOrder, messageAfterEnd, messageAfterRefresh, mutationRefusal,
  releaseFailure, startMockPaymentRequest, startRefundRequest, submitOrderRequest } = await import('../app/cart/page.tsx');
const { HomeAccountLinks } = await import('../app/home-account-links.tsx');
const { AccountRoleLinks } = await import('../app/account/page.tsx');
const { ProductDetailView } = await import('../app/products/[productId]/page.tsx');
const { ProductCartControls } = await import('../app/products/[productId]/cart-controls.tsx');
const { EngagementControlsView } = await import('../app/products/[productId]/engagement-controls.tsx');
const { ProductQuestions } = await import('../app/products/[productId]/questions.tsx');
const { PublicCustomerReviews } = await import('../app/products/[productId]/customer-reviews.tsx');
const { CustomerOrderPanel } = await import('../app/account/customer/order-panel.tsx');
const { CustomerClaimLine, evidenceFailure } = await import('../app/account/customer/customer-claims.tsx');
const { default: CustomerProfilePage } = await import('../app/account/customer/page.tsx');
const { PgMockPayment } = await import('../components/PgMockPayment.tsx');
const { pgMockText } = await import('../lib/pg-mock-client.ts');
const { KakaoMockLogin } = await import('../components/KakaoMockLogin.tsx');

const { act, create } = createRequire(new URL('../../mobile/package.json', import.meta.url))('react-test-renderer');
const api = 'http://127.0.0.1:9092';
const store = (seed = {}) => {
  const values = new Map(Object.entries(seed));
  return { values, getItem: (name) => values.get(name) ?? null, setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name) };
};
const orderKey = 'owool-checkout-order-id';
const reservationKey = 'owool-checkout-order-reservation-id';

/** answer(path, init)이 Response를 주거나 오류를 던진다. 타이머는 직접 돌린다. */
async function mount(t, element, answer, seed, origin = 'http://127.0.0.1:9091') {
  const names = ['window', 'document', 'fetch', 'FormData', 'IS_REACT_ACT_ENVIRONMENT'];
  const previous = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  const storage = store(seed); const timers = new Map(); const requests = [];
  const set = (name, value) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  let timer = 0;
  set('window', { sessionStorage: storage, location: { origin, assign() {} }, addEventListener() {}, removeEventListener() {},
    setInterval: (run, ms) => { timers.set(timer += 1, { run, ms }); return timer; }, clearInterval: (id) => timers.delete(id) });
  set('document', { getElementById: () => null });
  set('FormData', class { constructor(form) { this.form = form; } get(name) { return this.form.fields[name] ?? null; } });
  set('fetch', async (url, init = {}) => {
    const { pathname } = new URL(url); requests.push(`${init.method ?? 'GET'} ${pathname}`);
    return answer(pathname, init) ?? new Response(null, { status: 404 });
  });
  set('IS_REACT_ACT_ENVIRONMENT', true);
  let tree;
  t.after(async () => {
    if (tree) await act(() => tree.unmount());
    for (const [name, value] of previous) if (value) Object.defineProperty(globalThis, name, value); else delete globalThis[name];
  });
  await act(async () => { tree = create(element); });
  const texts = (node) => typeof node === 'string' ? node : node.children.map(texts).join('');
  const button = (label) => tree.root.findAllByType('button').find((node) => texts(node) === label);
  const submit = (fields, index = 0) => act(async () => {
    tree.root.findAllByType('form')[index].props.onSubmit({ preventDefault() {},
      currentTarget: { fields, reset() {}, querySelector: () => null } });
  });
  return { storage, requests, button, submit, root: tree.root, text: () => texts(tree.root),
    click: (label) => act(async () => { button(label).props.onClick(); }),
    tick: () => act(async () => { for (const { run, ms } of [...timers.values()]) if (ms >= 5000) run(); }) };
}

test('home and my account lead a signed-in customer to the cart', async (t) => {
  const me = (role) => (path) => path === '/auth/me' ? Response.json({ role }) : undefined;
  const links = (view) => view.root.findAllByType('a').map(({ props }) => props.href);
  assert.match(renderToStaticMarkup(createElement(HomeAccountLinks)), /href="\/login"/);
  assert.deepEqual(links(await mount(t, createElement(HomeAccountLinks), me('customer'))), ['/account', '/cart']);
  assert.deepEqual(links(await mount(t, createElement(HomeAccountLinks), me('seller'))), ['/account']);
  assert.deepEqual(links(await mount(t, createElement(HomeAccountLinks), () => new Response(null, { status: 401 }))), ['/login']);
  assert.match(renderToStaticMarkup(createElement(AccountRoleLinks, { role: 'customer' })), /href="\/cart"/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(AccountRoleLinks, { role: 'seller' })), /href="\/cart"/);
});

test('an environment with mock payment does not say ordering is unavailable', () => {
  const product = { productId: 'p1', title: '고추', description: '', sellerName: '농가', originLabel: '진주',
    shippingMode: 'seller_direct', options: [] };
  const detail = renderToStaticMarkup(createElement(ProductDetailView, { product }));
  assert.doesNotMatch(detail, /주문·결제는 준비 중/);
  assert.match(detail, /장바구니에서 주문[\s\S]*모의 결제/);
  const cart = (props) => renderToStaticMarkup(createElement(CartView, { edits: {}, busy: '', message: '', loading: false,
    items: [{ optionId: 'o', productId: 'p', title: '고추', optionName: '기본', quantity: 1, unitPriceWon: 1, availability: 'available' }],
    onEdit() {}, onSave() {}, onRemove() {}, ...props }));
  assert.match(cart({}), /결제 기능은 준비 중/);
  assert.doesNotMatch(cart({ paymentReady: true }), /준비 중/);
  assert.match(cart({ paymentReady: true }), /모의 결제/);
});

test('adding to the cart explains a held reservation, another role and a lost connection', async (t) => {
  const option = { id: 'o1', name: '500g', priceWon: 1000, sellableQuantity: 3 };
  const add = async (answer) => { const view = await mount(t, createElement(ProductCartControls, { option }), answer);
    await view.click('장바구니에 담기'); return view; };
  const held = await add(() => Response.json({ status: 'cart_conflict', reason: 'Active reservation exists' }, { status: 409 }));
  assert.match(held.text(), /재고를 예약 중[\s\S]*예약을 해제/);
  assert.equal(held.root.findAllByType('a')[0].props.href, '/cart');
  for (const answer of [() => Response.json({ reason: 'New reason' }, { status: 409 }), () => new Response(null, { status: 409 })])
    assert.match((await add(answer)).text(), /상품 상태나 재고가 바뀌었습니다/);
  assert.match((await add(() => new Response(null, { status: 403 }))).text(), /로그아웃한 뒤 구매자 역할로 다시 로그인/);
  const lost = await add(() => { throw new TypeError('Failed to fetch'); });
  assert.doesNotMatch(lost.text(), /Failed/);
  assert.match(lost.text(), /연결이 끊겨/);
});

test('no customer screen asks to switch roles, which the web cannot do', () => {
  const forbidden = renderToStaticMarkup(createElement(EngagementControlsView, { product: { productId: 'p', title: '고추', options: [] },
    access: 'forbidden', favorite: false, activeRestock: [], busy: '', message: '', onFavorite() {}, onRestock() {}, onCancel() {} }));
  assert.match(forbidden, /로그아웃한 뒤 구매자/);
  assert.doesNotMatch(forbidden, /전환/);
});

test('a failed load is not shown as an empty list of questions or reviews', async (t) => {
  for (const [component, props, empty] of [[ProductQuestions, { productId: 'p', title: '고추' }, /공개된 문의가 없습니다/],
    [PublicCustomerReviews, { productId: 'p' }, /공개된 리뷰가 없습니다/]]) {
    const failed = await mount(t, createElement(component, props), () => new Response(null, { status: 503 }));
    assert.match(failed.text(), /불러오지 못했습니다/);
    assert.doesNotMatch(failed.text(), empty);
    const none = await mount(t, createElement(component, props), (path) =>
      Response.json(path.endsWith('/questions') ? [] : { items: [], nextCursor: null }));
    assert.match(none.text(), empty);
  }
});

test('a blank report reason is explained and never sent', async (t) => {
  const review = { id: 'r1', rating: 5, body: '좋아요', version: 1, createdAt: '2026-10-07T00:00:00Z', imageIds: [] };
  const view = await mount(t, createElement(PublicCustomerReviews, { productId: 'p' }),
    () => Response.json({ items: [review], nextCursor: null }));
  await view.submit({ reason: '   ' });
  assert.match(view.text(), /신고 사유를 입력해 주세요/);
  assert.equal(view.requests.some((request) => request.startsWith('POST')), false);
});

test('looking up another order leaves the cart order alone', async (t) => {
  const found = { id: 'other', status: 'PAID', payableWon: 1, expiresAt: '2026-12-23T07:15:00Z', paidAt: null, shipments: [],
    address: { recipientName: '가상', phone: '01000000000', postalCode: '1', line1: '', line2: '' } };
  const view = await mount(t, createElement(CustomerOrderPanel, { apiOrigin: api, onClaimCreated() {} }), (path) =>
    path.endsWith('/orders') ? Response.json({ items: [], nextCursor: null }) :
      path.endsWith('/other') ? Response.json(found) : undefined);
  view.storage.setItem(orderKey, 'waiting');
  await act(async () => view.root.findByType('input').props.onChange({ currentTarget: { value: 'other' } }));
  await view.submit({});
  assert.match(view.text(), /주문 번호 other/);
  assert.equal(view.storage.getItem(orderKey), 'waiting');
});

const quote = { shipments: [], goodsWon: 1000, shippingWon: 0, totalWon: 1000 };
const held = { id: 'hold', status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00Z', endReason: null, lines: [], quote, pendingOrderId: 'waiting' };
const waiting = { id: 'waiting', status: 'PENDING_PAYMENT', payableWon: 1000, expiresAt: '2099-01-01T00:00:00Z', shipments: [] };
const cartServer = (order = () => Response.json(waiting), more = () => undefined) => (path, init) => more(path, init) ??
  (path === '/customer/cart' ? Response.json([]) : path.startsWith('/customer/checkout/reservations/') ? Response.json(held) :
    path.endsWith('/orders/waiting') ? order() : ['/customer/addresses', '/customer/promotions/coupons'].includes(path) ? Response.json([]) : undefined);

test('a new tab picks up the order waiting for payment', async (t) => {
  const view = await mount(t, createElement(CartPage), cartServer());
  assert.match(view.text(), /주문 번호 waiting · 결제대기/);
  assert.ok(view.button('모의 결제 승인 시험'));
  assert.equal(!!view.button('결제대기 주문 생성'), false);
  assert.equal(view.storage.getItem(orderKey), 'waiting');
  assert.equal(view.storage.getItem(reservationKey), 'hold');
});

test('the waiting order replaces another order this tab remembered, and a failed read is tried again', async (t) => {
  let broken = true;
  const view = await mount(t, createElement(CartPage), cartServer(() =>
    broken ? new Response(null, { status: 503 }) : Response.json(waiting)), { [orderKey]: 'viewed', [reservationKey]: 'old' });
  assert.equal(!!view.button('결제대기 주문 생성'), false);
  assert.match(view.text(), /결제대기 주문을 불러오고 있습니다/);
  assert.equal(view.button('예약 해제').props.disabled, true);
  broken = false;
  await view.tick();
  assert.match(view.text(), /주문 번호 waiting · 결제대기/);
});

test('adopting a waiting order needs an active reservation that names one', async () => {
  const storage = store(); const send = async () => Response.json(waiting);
  assert.equal(await adoptPendingOrder(api, storage, { ...held, pendingOrderId: null }, send), undefined);
  assert.equal(await adoptPendingOrder(api, storage, { ...held, status: 'EXPIRED' }, send), undefined);
  assert.equal(storage.values.size, 0);
  assert.equal((await adoptPendingOrder(api, storage, held, send)).reservationId, 'hold');
});

test('the five-second check keeps the payment result on screen', async (t) => {
  const view = await mount(t, createElement(CartPage), cartServer(undefined, (path) => path.endsWith('/payment-attempts') ?
    Response.json({ id: 'a', status: 'DECLINED', amountWon: 1000, mockOnly: true }) : undefined));
  await view.click('모의 결제 승인 시험');
  assert.match(view.text(), /모의 결제가 거절됐습니다/);
  await view.tick();
  assert.match(view.text(), /모의 결제가 거절됐습니다/);
  assert.equal(messageAfterRefresh('거절', false), '');
  assert.equal(messageAfterRefresh('예약 상태를 다시 확인하지 못했습니다. 잠시 후 재시도해 주세요', true), '');
});

test('the five-second check drops old words once the hold has ended', async (t) => {
  let ended = false;
  const view = await mount(t, createElement(CartPage), cartServer(undefined, (path) => path.endsWith('/payment-attempts') ?
    Response.json({ id: 'a', status: 'DECLINED', amountWon: 1000, mockOnly: true }) :
    ended && /\/reservations\/(?!active)[^/]+$/.test(path) ? Response.json({ ...held, status: 'EXPIRED' }) : undefined));
  await view.click('모의 결제 승인 시험');
  ended = true;
  await view.tick();
  assert.doesNotMatch(view.text(), /모의 결제가 거절됐습니다/);
  for (const kept of ['모의 결제 승인과 주문 확정을 확인했습니다', 'PG 모의 결제 승인과 주문 확정을 확인했습니다',
    '재고 예약이 취소되어 결제할 수 없습니다. 장바구니를 다시 확인해 주세요', pgMockText('review'), pgMockText('pending'),
    pgMockText('unconfirmed'), '모의 결제 확인이 지연 중입니다. 본인 주문 상태를 다시 확인해 주세요',
    '연결이 끊겨 모의 결제 결과를 확인하지 못했습니다. 본인 주문 상태를 다시 확인해 주세요']) {
    assert.equal(messageAfterEnd(kept, true), kept);
    assert.equal(messageAfterEnd(kept, false), '');
  }
  for (const old of [pgMockText('declined'), pgMockText('failed'), '주문 결과를 확인하지 못했습니다. 같은 버튼으로 다시 확인해 주세요'])
    assert.equal(messageAfterEnd(old, true), '');
});

test('opening the PG payment again clears the last payment result', async (t) => {
  const view = await mount(t, createElement(CartPage), cartServer());
  const pg = () => view.root.findByType(PgMockPayment).props;
  await act(async () => pg().onOrder(waiting, pgMockText('declined')));
  assert.match(view.text(), /PG 모의 결제가 거절됐습니다/);
  await act(async () => pg().onBusy(true));
  assert.doesNotMatch(view.text(), /PG 모의 결제가 거절됐습니다/);
  await act(async () => { pg().onOrder(waiting, pgMockText('review')); pg().onBusy(false); });
  assert.match(view.text(), /결제 결과에 확인이 필요합니다/);
});

test('a lost connection in the cart is explained in Korean', async (t) => {
  let lost = false;
  const view = await mount(t, createElement(CartPage), cartServer(undefined, (path) => {
    if (lost && path.endsWith('/payment-attempts')) throw new TypeError('Failed to fetch');
  }));
  lost = true;
  await view.click('모의 결제 승인 시험');
  assert.match(view.text(), /연결이 끊겨 모의 결제 결과를 확인하지 못했습니다/);
  assert.doesNotMatch(view.text(), /Failed to fetch/);
});

test('conflict reasons reach the customer and unknown reasons keep the old words', async () => {
  const storage = store(); const input = { reservationId: 'r', addressId: 'a', selections: {}, expectedPayableWon: 1 };
  const conflict = (reason) => async () => Response.json({ status: 'x', ...(reason ? { reason } : {}) }, { status: 409 });
  const order = (reason) => submitOrderRequest(api, storage, input, conflict(reason));
  await assert.rejects(() => order('Shipping unavailable'), /배송할 수 없는 지역[\s\S]*다른 배송지/);
  await assert.rejects(() => order('New reason'), /예약·가격·재고·혜택이 변경/);
  const refund = (reason) => startRefundRequest(api, storage, 'o', { shipmentOrderId: 's', lines: [], reasonCode: 'other', reason: '시험' }, conflict(reason));
  await assert.rejects(() => refund('Shipment already shipped'), /이미 출고된/);
  await assert.rejects(() => refund(), /상태가 변경/);
  const pay = (reason) => startMockPaymentRequest(api, storage, 'o', 'approve', conflict(reason));
  await assert.rejects(() => pay('Reservation cancelled'), /예약이 취소되어 결제할 수 없습니다/);
  await assert.rejects(() => pay(), /주문 상태가 변경/);
  assert.match(mutationRefusal('Active reservation exists'), /재고를 예약 중/);
  assert.match(mutationRefusal(undefined), /상품 상태나 재고가 바뀌었습니다/);
  assert.match(releaseFailure('Pending order exists'), /결제를 기다리는 주문/);
  assert.match(releaseFailure(undefined), /예약을 해제하지 못했습니다/);
});

test('a refund request without a quantity is explained, and a rejection shows its reason', async (t) => {
  const paid = { ...waiting, status: 'PAID', shipments: [{ id: 's1', key: 'k', payableWon: 1, lines: [{ optionId: 'o1', productName: '고추',
    optionName: '기본', quantity: 2, goodsPayableWon: 1 }] }] };
  const item = { id: 'c', status: 'REJECTED', reason: '취소', decisionReason: '이미 포장을 마쳤습니다', lines: [], history: [],
    amountFinal: false, estimateAvailable: true, totalRefundWon: 0, shippingRefundWon: 0, requestedAt: '2026-10-05T00:00:00Z' };
  const sent = [];
  const view = await mount(t, createElement(CustomerRefundView, { order: paid, cases: [item], busy: false, message: '',
    onRequest: (input) => sent.push(input), onRefresh() {} }), () => undefined);
  assert.match(view.text(), /반려 사유: 이미 포장을 마쳤습니다/);
  await view.submit({ 'quantity-o1': '0', reason: '취소' });
  assert.match(view.text(), /취소할 수량을 1개 이상 입력해 주세요/);
  assert.equal(sent.length, 0);
  await view.submit({ 'quantity-o1': '1', reason: '취소' });
  assert.doesNotMatch(view.text(), /취소할 수량을 1개 이상/);
  assert.equal(sent.length, 1);
});

test('filing the last available quantity still shows the receipt', async (t) => {
  const line = { productId: 'p', optionId: 'o', productName: '고추', optionName: '기본', quantity: 1, remainingQuantity: 1, claimAvailableQuantity: 1 };
  function Parent() {
    const [left, setLeft] = createRequire(import.meta.url)('react').useState(1);
    return createElement(CustomerClaimLine, { orderId: 'a', shipmentOrderId: 's', status: 'SHIPPED',
      line: { ...line, claimAvailableQuantity: left }, onCreated: () => setLeft(0) });
  }
  const view = await mount(t, createElement(Parent), () => Response.json({ id: 'claim-9' }));
  await view.submit({ kind: 'CLAIM', reasonCode: 'damaged', reason: '훼손', quantity: '1' });
  assert.match(view.text(), /클레임을 접수했습니다\. 접수 ID claim-9/);
  assert.equal(view.root.findAllByType('form').length, 0);
});

test('a refused photo asks for another photo instead of the same one', () => {
  for (const status of [400, 413]) {
    assert.match(evidenceFailure(status), /다른 사진/);
    assert.doesNotMatch(evidenceFailure(status), /같은 파일로/);
  }
  assert.match(evidenceFailure(500), /같은 파일로 다시 시도/);
});

test('the result of saving notification settings stays beside its button', async (t) => {
  const view = await mount(t, createElement(CustomerProfilePage), (path) => path === '/auth/me' ? Response.json({ role: 'customer' }) :
    path === '/customer/preferences' ? Response.json({ marketingEmail: false, marketingSms: false, push: false }) :
      path === '/customer/addresses' ? Response.json([]) : undefined);
  const section = view.root.findByProps({ 'aria-labelledby': 'consent-title' });
  await act(async () => section.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(section.findAllByProps({ role: 'status' }).map(({ children }) => children.join('')).join(), '수신 설정을 저장했습니다');
});

test('mock buttons explain the address they need', async (t) => {
  for (const [element, label] of [[createElement(KakaoMockLogin, { enabled: true, customer: true }), '카카오 모의 로그인'],
    [createElement(PgMockPayment, { orderId: 'o', disabled: false, onBusy() {}, onOrder() {} }), 'PG 브라우저 모의 결제']]) {
    const wrong = await mount(t, element, () => undefined, {}, 'http://localhost:9091');
    assert.match(wrong.text(), /http:\/\/127\.0\.0\.1:9091 주소로 열어 주세요/);
    assert.equal(wrong.button(label).props.disabled, true);
    const right = await mount(t, element, () => undefined);
    assert.doesNotMatch(right.text(), /주소로 열어/);
    assert.equal(right.button(label).props.disabled, false);
  }
});
