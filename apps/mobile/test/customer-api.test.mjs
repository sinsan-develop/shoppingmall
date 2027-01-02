import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
const implementation = await import('../src/customer-api.ts');

test('카카오 mock 세 요청은 정확 body·Origin·cookie를 사용하며 401은 기존 세션을 지우지 않는다',async t=>{
  let deny=false;const options=[];
  const {base,requests}=await serve(t,(_req,res)=>json(res,{status:'ok',mockOnly:true},deny?401:200));
  const api=client(base,{send:async(url,init)=>{options.push(init);return fetch(url,init);}});
  let expired=0;api.onSessionExpired=()=>expired++;
  const proof={transactionId:'T'.repeat(43),state:'S'.repeat(43),verifier:'V'.repeat(43)};
  await api.startKakaoMock({client:'android',state:proof.state,challenge:'D'.repeat(43),method:'S256'});
  await api.completeKakaoMock({...proof,code:'C'.repeat(43)});await api.cancelKakaoMock(proof);
  assert.deepEqual(requests.map(r=>r.path),['/auth/kakao-mock/start','/auth/kakao-mock/complete','/auth/kakao-mock/cancel']);
  assert.deepEqual(requests[1].body,{...proof,code:'C'.repeat(43)});
  assert.equal(requests[0].origin,'http://127.0.0.1:9091');assert.ok(options.every(o=>o.credentials==='include'));
  deny=true;await assert.rejects(api.completeKakaoMock({...proof,code:'C'.repeat(43)}),e=>e.code==='unauthorized');assert.equal(expired,0);
});
const key1 = 'b243a3fc-a728-4cde-a43c-3f898c963900';
const key2 = 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299';
async function serve(t, handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const binary = bytes.length && req.headers['content-type'] !== 'application/json';
    requests.push({ path: req.url, method: req.method, origin: req.headers.origin,
      key: req.headers['idempotency-key'], body: bytes.length ? binary ? [...bytes] : JSON.parse(bytes.toString()) : undefined,
      ...(binary ? { contentType: req.headers['content-type'] } : {}) });
    handler(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}
function client(base, options = {}) {
  assert.equal(typeof implementation.CustomerApi, 'function', '고객 앱 HTTP 클라이언트 미구현');
  return new implementation.CustomerApi({ apiOrigin: base, webOrigin: 'http://127.0.0.1:9091',
    createKey: () => key1, ...options });
}
function json(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value));
}

test('catalog filters and home use existing public contracts without unsupported conditions', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, []));
  const api = client(base);
  await api.categories(); await api.sellers(); await api.home(); await api.homeEvent(key1);
  await api.products('고추', 2, { categoryId: key1, sellerId: key2, sort: 'price_asc' });
  assert.deepEqual(requests.slice(0, 4).map(x => x.path), ['/catalog/categories', '/catalog/sellers', '/home/content', `/home/events/${key1}`]);
  const params = new URL(requests.at(-1).path, base).searchParams;
  assert.equal(params.get('q'), '고추'); assert.equal(params.get('page'), '2'); assert.equal(params.get('sort'), 'price_asc');
  assert.equal(params.get('categoryId'), key1); assert.equal(params.get('sellerId'), key2);
  await assert.rejects(api.products('', 1, { sort: 'popular' }), e => e.code === 'invalid');
  await assert.rejects(api.products('', 1, { categoryId: 'bad' }), e => e.code === 'invalid');
  assert.equal(requests.length, 5);
});

test('signup/reset use existing uniform intake routes without roles, tokens or passwords', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, { status: 'accepted' }));
  const api = client(base);
  assert.deepEqual(await api.startAccountRequest('signup', ' qa@example.invalid '), { status: 'accepted' });
  assert.deepEqual(await api.startAccountRequest('reset', 'qa@example.invalid'), { status: 'accepted' });
  assert.deepEqual(requests.map(({ path, body, origin }) => ({ path, body, origin })), [
    { path: '/auth/customer-signup/start', body: { email: 'qa@example.invalid' }, origin: 'http://127.0.0.1:9091' },
    { path: '/auth/password-reset/start', body: { email: 'qa@example.invalid' }, origin: 'http://127.0.0.1:9091' },
  ]);
  await assert.rejects(api.startAccountRequest('signup', 'invalid'), e => e.code === 'invalid');
  assert.equal(requests.length, 2);
});
test('unavailable intake is not accepted and deletion request does not delete the account', async t => {
  const { base, requests } = await serve(t, (req, res) => req.url === '/customer/deletion-request'
    ? json(res, { id: key1, status: 'requested' }) : json(res, { secret: 'never display' }, 503));
  const api = client(base);
  await assert.rejects(api.startAccountRequest('reset', 'qa@example.invalid'), e => e.code === 'unavailable' && !e.message.includes('never display'));
  assert.deepEqual(await api.requestDeletion(), { id: key1, status: 'requested' });
  assert.equal(requests.at(-1).method, 'POST'); assert.equal(requests.at(-1).body, undefined);
});

test('favorites and restock use owned customer routes and exact option identity', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, []));
  const api = client(base);
  await api.favorites(); await api.addFavorite(key1); await api.removeFavorite(key1);
  await api.restockSubscriptions(); await api.subscribeRestock(key1, key2); await api.cancelRestock(key2);
  assert.deepEqual(requests.map(({ path, method, body }) => ({ path, method, body })), [
    { path: '/customer/favorites', method: 'GET', body: undefined },
    { path: `/customer/favorites/${key1}`, method: 'PUT', body: undefined },
    { path: `/customer/favorites/${key1}`, method: 'DELETE', body: undefined },
    { path: '/customer/restock-subscriptions', method: 'GET', body: undefined },
    { path: '/customer/restock-subscriptions', method: 'POST', body: { productId: key1, optionId: key2 } },
    { path: `/customer/restock-subscriptions/${key2}`, method: 'DELETE', body: undefined },
  ]);
  assert.ok(requests.filter(r => r.method !== 'GET').every(r => r.origin === 'http://127.0.0.1:9091'));
});

test('owned coupons load from existing route and grant selectors survive preview and submission', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, []));
  const api = client(base); await api.coupons();
  const selections = { goodsCoupon: { grantId: key1 }, shippingCoupons: [{ shipmentKey: 'seller:qa', grantId: key2 }] };
  await api.promotionQuote(key1, selections);
  await api.submitOrder({ reservationId: key1, addressId: key2, expectedPayableWon: 4500, selections });
  assert.equal(requests[0].path, '/customer/promotions/coupons');
  assert.deepEqual(requests[1].body, selections); assert.deepEqual(requests[2].body.selections, selections);
});

test('refund response loss retries the same request key and confirmed request ends its intent', async t => {
  let lose = true;
  const { base, requests } = await serve(t, (req, res) => {
    if (req.method === 'POST' && lose) { lose = false; req.socket.destroy(); return; }
    json(res, req.method === 'POST' ? { id: key2, status: 'REQUESTED' } : []);
  });
  let index = 0; const api = client(base, { createKey: () => [key1, key2][index++] });
  const input = { shipmentOrderId: key2, lines: [{ optionId: key1, quantity: 1 }], reasonCode: 'customer_request', reason: '가상 취소' };
  await assert.rejects(api.requestRefund(key1, input), e => e.code === 'offline');
  await api.requestRefund(key1, input); await api.requestRefund(key1, input); await api.refunds(key1);
  assert.deepEqual(requests.slice(0, 3).map(r => r.key), [key1, key1, key2]);
  assert.deepEqual(requests[1].body, input);
  assert.equal(requests[3].path, `/customer/checkout/orders/${key1}/refund-cases`);
});

test('purchase confirmation, review and claim requests use customer-only contracts', async t => {
  const { base, requests } = await serve(t, (req, res) => json(res, req.url.includes('/confirmations/') ? {} : { id: key2, status: 'PENDING' }));
  const api = client(base);
  await api.confirmPurchase(key1, key2, key1); await api.confirmation(key2, key1);
  await api.createReview(key2, 4, '가상 후기'); await api.review(key2); await api.editReview(key2, 5, '수정 후기');
  const input = { orderId: key1, shipmentOrderId: key2, optionId: key1, kind: 'RETURN', reasonCode: 'damaged', reason: '가상 파손', quantity: 1 };
  await api.createClaim(input); await api.claim(key2); await api.claims('older cursor');
  assert.deepEqual(requests[0].body, { orderId: key1, shipmentOrderId: key2, optionId: key1 });
  assert.deepEqual(requests[2].body, { confirmationId: key2, rating: 4, text: '가상 후기' });
  assert.equal(requests[4].method, 'PUT'); assert.deepEqual(requests[4].body, { rating: 5, text: '수정 후기' });
  assert.deepEqual(requests[5].body, input);
  assert.equal(requests[7].path, '/customer/support/claims?cursor=older%20cursor');
  assert.ok(requests.filter(r => r.method !== 'GET').every(r => r.origin === 'http://127.0.0.1:9091' && r.key === key1));
});

test('image upload sends original binary MIME, retains ambiguous retry key and rejects size/type before network', async t => {
  let lose = true;
  const { base, requests } = await serve(t, (req, res) => {
    if (lose) { lose = false; req.socket.destroy(); return; } json(res, { id: key2 });
  });
  let index = 0; const api = client(base, { createKey: () => [key1, key2][index++] });
  const image = { name: '시험.png', mimeType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]).buffer };
  await assert.rejects(api.uploadAttachment('review', key1, image), e => e.code === 'offline');
  await api.uploadAttachment('review', key1, image);
  await api.uploadAttachment('claim', key1, image);
  assert.deepEqual(requests.map(r => r.key), [key1, key1, key2]);
  assert.equal(requests[1].path, `/customer/support/reviews/${key1}/images`);
  assert.equal(requests[2].path, `/customer/support/claims/${key1}/evidence`);
  assert.deepEqual(requests[1].body, [137, 80, 78, 71]); assert.equal(requests[1].contentType, 'image/png');
  assert.equal(requests[1].origin, 'http://127.0.0.1:9091');
  await assert.rejects(api.uploadAttachment('review', key1, { ...image, mimeType: 'image/svg+xml' }), e => e.code === 'invalid');
  await assert.rejects(api.uploadAttachment('review', key1, { ...image, bytes: new ArrayBuffer(5 * 1024 * 1024 + 1) }), e => e.code === 'invalid');
  assert.equal(requests.length, 3);
});
test('server quote is authoritative and cart writes use existing customer contract', async t => {
  const { base, requests } = await serve(t, (req, res) => {
    json(res, req.url === '/customer/cart/quote' ? { totalWon: 57000, goodsWon: 66000, shippingWon: 0 } : []);
  });
  const api = client(base);
  assert.equal((await api.quote()).totalWon, 57000);
  await api.setCartItem(key1, 2);
  assert.deepEqual(requests[1], { path: `/customer/cart/items/${key1}`, method: 'PUT',
    origin: 'http://127.0.0.1:9091', key: undefined, body: { quantity: 2 } });
});
test('lost order response retains retry key but changed input receives new key', async t => {
  let lost = true;
  const { base, requests } = await serve(t, (req, res) => {
    if (lost) { lost = false; req.socket.destroy(); return; }
    json(res, { id: key2, status: 'PENDING_PAYMENT', payableWon: 57000, shipments: [] });
  });
  let index = 0; const api = client(base, { createKey: () => [key1, key2][index++] });
  const input = { reservationId: key1, addressId: key2, expectedPayableWon: 57000, selections: {} };
  await assert.rejects(api.submitOrder(input), e => e.code === 'offline');
  await api.submitOrder(input);
  await api.submitOrder({ ...input, expectedPayableWon: 56000 });
  assert.deepEqual(requests.map(r => r.key), [key1, key1, key2]);
  assert.deepEqual(requests[1].body, input);
});
test('session expiry requests login without leaking server error body', async t => {
  const { base } = await serve(t, (_req, res) => json(res, { secret: 'must not surface' }, 401));
  const api = client(base); let expired = 0; api.onSessionExpired = () => { expired++; };
  await assert.rejects(api.addresses(), e => e.code === 'unauthorized' && !e.message.includes('secret'));
  assert.equal(expired, 1);
});

test('failed logout keeps the session and request keys while success or an already ended session signs out', async t => {
  let status = 503; let sequence = 0;
  const { base, requests } = await serve(t, (req, res) => json(res, { status: 'ok' }, req.url === '/auth/logout' ? status : 200));
  const api = client(base, { createKey: () => ++sequence === 1 ? key1 : key2 });
  let expired = 0; api.onSessionExpired = () => { expired++; };
  const input = { reservationId: key1, addressId: key2, expectedPayableWon: 9000, selections: {} };
  await api.submitOrder(input);
  await assert.rejects(api.logout(), error => error.code === 'unavailable' && error.status === 503 &&
    /로그아웃하지 못했습니다/.test(error.message));
  assert.equal(expired, 0);
  await api.submitOrder(input);
  assert.deepEqual(requests.filter(item => item.path === '/customer/checkout/orders').map(item => item.key), [key1, key1]);
  status = 401; await api.logout(); assert.equal(expired, 1);
  status = 200; await api.logout(); assert.equal(expired, 2);
});

test('silent startup session expiry preserves newer request keys while normal expiry still clears them', async t => {
  const { base, requests } = await serve(t, (req, res) => json(res, {}, req.url === '/auth/me' ? 401 : 200));
  let sequence = 0; const api = client(base, { createKey: () => ++sequence === 1 ? key1 : key2 });
  let expired = 0; api.onSessionExpired = () => { expired++; };
  const input = { reservationId: key1, addressId: key2, expectedPayableWon: 9000, selections: {} };
  await api.submitOrder(input);
  await assert.rejects(api.me(false), error => error.code === 'unauthorized');
  assert.equal(expired, 0);
  await api.submitOrder(input);
  assert.deepEqual(requests.filter(item => item.path === '/customer/checkout/orders').map(item => item.key), [key1, key1]);
  await assert.rejects(api.me(), error => error.code === 'unauthorized');
  assert.equal(expired, 1);
  await api.submitOrder(input);
  assert.deepEqual(requests.filter(item => item.path === '/customer/checkout/orders').map(item => item.key), [key1, key1, key2]);
});
test('stock conflict, disabled payment, and denied role are not successes', async t => {
  const { base } = await serve(t, (req, res) => json(res, {},
    req.url.includes('payment') ? 404 : req.url.includes('cart') ? 409 : 403));
  const api = client(base);
  await assert.rejects(api.setCartItem(key1, 2), e => e.code === 'conflict');
  await assert.rejects(api.payMock(key1, 'approve'), e => e.code === 'not_found');
  await assert.rejects(api.preferences(), e => e.code === 'forbidden');
});
test('questions and opt-out preferences are sent to existing save endpoints', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, { status: 'ok' }));
  const api = client(base);
  await api.askQuestion(key1, '발송일 문의');
  await api.savePreferences({ marketingEmail: false, marketingSms: false, push: false });
  assert.deepEqual(requests.map(r => [r.path, r.body]), [
    ['/customer/support/questions', { productId: key1, text: '발송일 문의' }],
    ['/customer/preferences', { marketingEmail: false, marketingSms: false, push: false }],
  ]);
});
const home = { label: '집', recipientName: '받는 이', phone: '010-0000-1111', postalCode: '04524', line1: '가상로 1', line2: '', isDefault: true };
test('배송지 저장 재시도는 같은 번호, 저장된 뒤나 충돌 뒤에는 새 번호를 쓴다', async t => {
  const answers = ['drop', 200, 409, 200];
  const { base, requests } = await serve(t, (req, res) => { const answer = answers.shift();
    if (answer === 'drop') req.socket.destroy(); else json(res, { id: key1 }, answer); });
  let sequence = 0; const api = client(base, { createKey: () => `request-${++sequence}` });
  await assert.rejects(api.addAddress(home), e => e.code === 'offline');
  await api.addAddress(home);
  await assert.rejects(api.addAddress(home), e => e.code === 'conflict' && e.message.includes('배송지'));
  await api.addAddress(home);
  assert.deepEqual(requests.map(r => r.key), ['request-1', 'request-1', 'request-2', 'request-3']);
});
test('배송지 수정·삭제는 해당 배송지 주소로만 보낸다', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, { id: key1 }));
  const api = client(base);
  await api.updateAddress(key1, home); await api.removeAddress(key2);
  assert.deepEqual(requests.map(r => [r.method, r.path, r.body]),
    [['PUT', `/customer/addresses/${key1}`, home], ['DELETE', `/customer/addresses/${key2}`, undefined]]);
});
test('catalog pagination uses supported sort and numeric page, with array response', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, [{ productId: key1, title: '고추' }]));
  const result = await client(base).products('고추', 2);
  const query = new URL(requests[0].path, base).searchParams;
  assert.equal(query.get('sort'), 'latest');
  assert.equal(query.get('page'), '2');
  assert.equal(query.get('q'), '고추');
  assert.equal(query.has('cursor'), false);
  assert.deepEqual(result, [{ productId: key1, title: '고추' }]);
});
test('paid-order pagination explicitly supplies required status and limit', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, { items: [], nextCursor: null }));
  await client(base).orders('opaque-cursor');
  const query = new URL(requests[0].path, base).searchParams;
  assert.equal(query.get('status'), 'PAID');
  assert.equal(query.get('limit'), '20');
  assert.equal(query.get('cursor'), 'opaque-cursor');
});
test('finished reservation permits a fresh reservation key', async t => {
  const { base, requests } = await serve(t, (req, res) => json(res, { id: key1, status: 'ACTIVE' },
    req.url.endsWith('/active') ? 404 : 200));
  let index = 0; const api = client(base, { createKey: () => [key1, key2][index++] });
  await api.reserve(); await api.activeReservation(); await api.reserve();
  assert.deepEqual(requests.filter(r => r.method === 'POST').map(r => r.key), [key1, key2]);
});
test('confirmed question ends its retry intent; a new identical question receives new key', async t => {
  const { base, requests } = await serve(t, (_req, res) => json(res, { id: key1 }));
  let index = 0; const api = client(base, { createKey: () => [key1, key2][index++] });
  await api.askQuestion(key1, '같은 문의'); await api.askQuestion(key1, '같은 문의');
  assert.deepEqual(requests.map(r => r.key), [key1, key2]);
});
test('비밀번호가 틀린 로그인은 만료가 아니라 확인할 칸을 알리고, 그 밖의 만료 안내는 그대로다', async t => {
  const { base } = await serve(t, (_req, res) => json(res, { status: 'invalid_credentials' }, 401));
  const api = client(base); let expired = 0; api.onSessionExpired = () => { expired++; };
  await assert.rejects(api.login('qa@example.test', 'wrong'), e => e.code === 'unauthorized' && e.status === 401 &&
    e.message === '이메일과 비밀번호를 확인해 주세요.');
  assert.equal(expired, 0);
  await assert.rejects(api.me(), e => e.message.includes('로그인이 만료'));
  assert.equal(expired, 1);
});
test('서버가 알려 준 거절 까닭만 우리말로 바꾸고 모르는 까닭은 기존 안내를 쓴다', async t => {
  let reason;
  const { base } = await serve(t, (_req, res) => json(res, { status: 'conflict', reason }, 409));
  const api = client(base);
  for (const [value, expected] of [['Pending order exists', '결제를 기다리는 주문'], ['Active reservation exists', '이미 예약한 재고'],
    ['Shipping unavailable', '배송할 수 없습니다'], ['Reservation cancelled', '예약이 취소되어'],
    ['Shipment already shipped', '이미 출고된'], ['Unknown internal', '다시 조회해 주세요'], [undefined, '다시 조회해 주세요']]) {
    reason = value;
    await assert.rejects(api.cart(), e => e.code === 'conflict' && e.message.includes(expected) && !e.message.includes('internal'), String(value));
  }
});
