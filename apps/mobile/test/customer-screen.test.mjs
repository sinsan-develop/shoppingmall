import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { randomBytes,createHash } from 'node:crypto';
import { createKakaoMockFlow } from '../src/kakao-mock-core.ts';
import { createPgMockFlow } from '../src/pg-mock-core.ts';
import { test } from 'node:test';
import { build } from 'esbuild';
import React from 'react';
import { act, create } from 'react-test-renderer';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const require = createRequire(import.meta.url);
const key = 'b243a3fc-a728-4cde-a43c-3f898c963900';
const paidLabel = '시험 고추 1kg · 2026. 12. 25. 오전 1:00:00 · 9,000원';
const paidItem = order => ({ id: order.id, status: order.status, payableWon: order.payableWon, createdAt: '2026-12-24T16:00:00.000Z',
  productSummary: { productName: '시험 고추', optionName: '1kg', lineCount: 1 } });
async function component() {
  const result = await build({ stdin: { contents: 'export {default} from "./src/CustomerApp"; export {CustomerApi} from "./src/customer-api";',
      resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'tsx' },
    bundle: true, write: false, jsx: 'automatic', platform: 'node', format: 'cjs', external: ['react'],
    plugins: [{ name: 'native-controls', setup(builder) {
      builder.onResolve({ filter: /^react-native$/ }, () => ({ path: 'native-controls', namespace: 'native' }));
      builder.onLoad({ filter: /.*/, namespace: 'native' }, () => ({ contents:
        'export const Text="Text",View="View",ScrollView="ScrollView",FlatList="FlatList",Pressable="Pressable",TextInput="TextInput",Switch="Switch",SafeAreaView="SafeAreaView",ActivityIndicator="ActivityIndicator",Image="Image",KeyboardAvoidingView="KeyboardAvoidingView";export const StatusBar=Object.assign(()=>null,{currentHeight:24});export const StyleSheet={create:x=>x};', loader: 'js' }));
    } }] });
  const mod = { exports: {} }; new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports;
}
async function ready(t, status = {}, overrides = {}, props = {}, holds = {}) {
  const requests = [];
  let signedIn = false;
  const server = createServer(async (req, res) => {
    const responseStatus = status[req.url] ?? (req.url === '/auth/me' && !signedIn && !overrides[req.url] ? 401 :
      req.url === '/customer/checkout/reservations/active' ? 404 : 200);
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    requests.push([req.url, req.method, body.length ? req.headers['content-type'] === 'application/json' ? JSON.parse(body.toString()) : [...body] : undefined]);
    if (holds[req.url]) await (typeof holds[req.url] === 'function' ? holds[req.url](req) : holds[req.url]);
    if (status[req.url] === 'disconnect') { req.socket.destroy(); return; }
    if (req.url === '/auth/login' && responseStatus === 200) signedIn = true;
    if (req.url === '/auth/kakao-mock/complete' && responseStatus === 200) signedIn = true;
    if (req.url === '/auth/logout' && responseStatus === 200) signedIn = false;
    const value = req.url.startsWith('/catalog/products?') ? [{ productId: key, title: '시험 고추', sellerName: '시험 농가', originLabel: '국내', minPriceWon: 3000 }] :
      req.url === '/auth/me' ? { role: 'customer' } : req.url === '/customer/cart/quote' ? { totalWon: 9000, goodsWon: 6000, shippingWon: 3000, shipments: [] } :
      req.url === '/customer/cart' ? [{ optionId: key, productId: key, title: '시험 고추', optionName: '1kg', quantity: 2, unitPriceWon: 3000, availability: 'available' }] :
      req.url === '/customer/addresses' ? [{ id: key, label: '집', line1: '가상 주소', recipientName: 'QA', phone: '010-0000-0001', postalCode: '04524', line2: '', isDefault: true }] :
      req.url === '/customer/preferences' ? { marketingEmail: false, marketingSms: false, push: false } : { status: 'ok' };
    res.writeHead(responseStatus,
      { 'content-type': 'application/json' }); res.end(JSON.stringify(overrides[req.url] ??
        (req.url === '/catalog/categories' || req.url === '/catalog/sellers' || req.url === '/customer/promotions/coupons' ||
          req.url === '/customer/favorites' || req.url === '/customer/restock-subscriptions' || req.url.endsWith('/refund-cases') ? [] :
          req.url === '/home/content' ? { menu: [], events: [], recommendations: [] } : value)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const { default: App, CustomerApi } = await component();
  const api = new CustomerApi({ apiOrigin: `http://127.0.0.1:${server.address().port}`, webOrigin: 'http://127.0.0.1:9091', createKey: () => key });
  // Observe settlement of real HTTP client calls, without replacing their responses or effects.
  const sessionSettled = [];
  const readSession = api.me.bind(api);
  api.me = (...args) => readSession(...args).finally(() => { sessionSettled.push(true); });
  let tree;
  await act(async () => { tree = create(React.createElement(App, { api, ...(typeof props==='function'?props(api):props) })); });
  t.after(() => act(() => tree.unmount()));
  return { tree, requests, status, overrides, api, sessionSettled };
}

test('이메일 HTTP 처리 중 이전 mock 버튼 핸들러도 새 인증을 시작하지 않는다',async t=>{
  let release;const hold=new Promise(resolve=>{release=resolve;});const urls=[],id='T'.repeat(43);
  const {tree,requests}=await ready(t,{}, {'/auth/kakao-mock/start':{transactionId:id,mockOnly:true,
    expiresAt:new Date(Date.now()+300000).toISOString(),authorizeUrl:`http://127.0.0.1:9091/auth/kakao-mock/authorize#transactionId=${id}&decisionTicket=${'D'.repeat(43)}`}},
    api=>({kakaoMock:{flow:createKakaoMockFlow({api,randomBytes:()=>randomBytes(32),digest:async x=>createHash('sha256').update(x).digest(),openUrl:async x=>urls.push(x)}),subscribe:()=>()=>{}}}),
    {'/auth/login':hold});
  await until(()=>button(tree,'로그인')?.props.disabled===false);
  await act(async()=>button(tree,'로그인').props.onPress());
  await act(async()=>{
    tree.root.findAllByType('TextInput').find(x=>x.props.accessibilityLabel==='이메일').props.onChangeText('qa@example.test');
    tree.root.findAllByType('TextInput').find(x=>x.props.accessibilityLabel==='비밀번호').props.onChangeText('Test-passphrase-1014');
  });
  const oldMock=button(tree,'카카오 모의 로그인').props.onPress;
  try{
    await act(async()=>{button(tree,'구매자 로그인').props.onPress();oldMock();});
    await until(()=>requests.some(r=>r[0]==='/auth/login'));
    await act(async()=>oldMock());
    assert.equal(requests.filter(r=>r[0]==='/auth/kakao-mock/start').length,0);
    assert.equal(urls.length,0);
    assert.equal(button(tree,'카카오 모의 로그인').props.disabled,true);
  }finally{release();}
  await until(()=>button(tree,'로그아웃'));
});
test('모의 브라우저 복귀는 실제 HTTP complete·me 뒤만 개인 배송지 화면을 연다',async t=>{
  let listener;const urls=[],id='T'.repeat(43),ticket='D'.repeat(43);
  const {tree,requests}=await ready(t,{}, {'/auth/kakao-mock/start':{transactionId:id,
    authorizeUrl:`http://127.0.0.1:9091/auth/kakao-mock/authorize#transactionId=${id}&decisionTicket=${ticket}`,
    expiresAt:new Date(Date.now()+300000).toISOString(),mockOnly:true}},api=>({kakaoMock:{
      flow:createKakaoMockFlow({api,randomBytes:()=>randomBytes(32),digest:async x=>createHash('sha256').update(x).digest(),openUrl:async x=>urls.push(x)}),
      subscribe:handler=>{listener=handler;return()=>{listener=undefined;};},
    }}));
  await until(()=>button(tree,'로그인')?.props.disabled===false);
  await act(async()=>button(tree,'로그인').props.onPress());
  assert.ok(button(tree,'카카오 모의 로그인'),'명시 개발 mock 버튼');assert.equal(urls.length,0);
  await act(async()=>button(tree,'카카오 모의 로그인').props.onPress());await until(()=>urls.length===1);
  assert.equal(requests.filter(r=>r[0]==='/auth/kakao-mock/complete').length,0);
  const state=requests.find(r=>r[0]==='/auth/kakao-mock/start')[2].state;
  await act(async()=>listener(`owoolmall-dev://auth/kakao-mock/return#transactionId=${id}&state=${state}&code=${'C'.repeat(43)}`));
  await until(()=>button(tree,'로그아웃'));
  assert.equal(requests.filter(r=>r[0]==='/auth/kakao-mock/complete').length,1);
  await act(async()=>button(tree,'배송지·알림').props.onPress());await until(()=>text(tree).includes('가상 주소'));
  assert.ok(requests.some(r=>r[0]==='/customer/addresses'));
});
async function until(check, describe = () => '') {
  for (let i = 0; i < 50; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    if (check()) return;
  }
  assert.fail(`화면 상태 전이가 완료되지 않음 ${describe()}`);
}
function text(tree) {
  const output = [];
  function visit(node) {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    if (node.type === 'Text') output.push((node.children ?? []).filter(x => typeof x !== 'object').join(''));
    else (node.children ?? []).forEach(visit);
  }
  visit(tree.toJSON()); return output.join('\n');
}
function button(tree, label) { return tree.root.findAllByType('Pressable').find(node => node.props.accessibilityLabel === label); }
async function login(tree) {
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => { button(tree, '로그인').props.onPress(); });
  await act(async () => {
    tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '이메일').props.onChangeText('qa@example.test');
    tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '비밀번호').props.onChangeText('Test-passphrase-1014');
  });
  await act(async () => { button(tree, '구매자 로그인').props.onPress(); });
  await until(() => text(tree).includes('로그아웃') && button(tree, '장바구니')?.props.disabled === false);
}

test('Android 알림은 명시 요청만 실행하고 거부 시 기존 확인 경로를 유지한다', async t => {
  let prompts = 0;
  const notifications = { readPermission: async () => 'undetermined',
    requestPermission: async () => { prompts++; return 'denied'; }, sendMock: async () => { throw Error('거부 시 발송 금지'); }, clearMock: async () => {} };
  const { tree, requests } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [], nextCursor: null } }, { notifications, enableMockNotifications: true });
  await login(tree);
  await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => button(tree, 'Android 알림 권한 요청'));
  assert.equal(prompts, 0);
  await act(async () => button(tree, 'Android 알림 권한 요청').props.onPress());
  await until(() => text(tree).includes('거부됨'));
  assert.equal(prompts, 1);
  assert.equal(button(tree, '개발용 모의 알림 보내기').props.disabled, true);
  assert.ok(text(tree).includes('주문·내 문의'));
  assert.equal(requests.some(([path, method]) => path === '/customer/preferences' && method !== 'GET'), false);
  await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => text(tree).includes('본인 결제 완료 주문·배송'));
});

test('Android 알림 허용은 서버 동의와 독립이며 모의 알림은 명시 개발 옵션에만 보인다', async t => {
  let sends = 0;
  const notifications = { readPermission: async () => 'granted', requestPermission: async () => 'granted',
    sendMock: async () => { sends++; }, clearMock: async () => {} };
  const { tree, requests } = await ready(t, {}, {}, { notifications, enableMockNotifications: true });
  await login(tree);
  await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => button(tree, '개발용 모의 알림 보내기')?.props.disabled === false);
  assert.equal(sends, 0);
  await act(async () => button(tree, '개발용 모의 알림 보내기').props.onPress());
  await until(() => text(tree).includes('모의 알림 표시를 요청했습니다'));
  assert.equal(sends, 1);
  assert.equal(requests.some(([path, method]) => path === '/customer/preferences' && method !== 'GET'), false);
  const normal = await ready(t, {}, {}, { notifications });
  await login(normal.tree);
  await act(async () => button(normal.tree, '배송지·알림').props.onPress());
  await until(() => text(normal.tree).includes('기기 알림 권한'));
  assert.equal(button(normal.tree, '개발용 모의 알림 보내기'), undefined);
});

test('알림 OS 오류를 숨김 성공으로 표시하지 않고 서버 설정과 상품 탐색은 유지한다', async t => {
  const notifications = { readPermission: async () => { throw Error('private-native-error'); },
    requestPermission: async () => { throw Error('private-native-error'); }, sendMock: async () => {}, clearMock: async () => {} };
  const { tree } = await ready(t, {}, {}, { notifications, enableMockNotifications: true });
  await login(tree);
  await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => text(tree).includes('기기 알림 상태를 확인하지 못했습니다'));
  assert.equal(text(tree).includes('private-native-error'), false);
  assert.equal(button(tree, '개발용 모의 알림 보내기').props.disabled, true);
  assert.equal(button(tree, '수신 설정 저장').props.disabled, false);
});

test('권한 요청 중 중복 클릭과 늦은 초기 조회가 허용 결과를 덮어쓰지 않는다', async t => {
  let resolveRead, resolveRequest, reads = 0, prompts = 0;
  const heldRead = new Promise(resolve => { resolveRead = resolve; });
  const heldRequest = new Promise(resolve => { resolveRequest = resolve; });
  t.after(() => { resolveRead('denied'); resolveRequest('granted'); });
  const notifications = { readPermission: async () => ++reads === 1 ? heldRead : 'granted',
    requestPermission: async () => { prompts++; return heldRequest; }, sendMock: async () => {}, clearMock: async () => {} };
  const { tree } = await ready(t, {}, {}, { notifications, enableMockNotifications: true }); await login(tree);
  await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => button(tree, 'Android 알림 권한 요청'));
  const request = button(tree, 'Android 알림 권한 요청').props.onPress;
  await act(async () => { request(); request(); });
  assert.equal(prompts, 1);
  await act(async () => resolveRequest('granted'));
  await until(() => button(tree, '개발용 모의 알림 보내기')?.props.disabled === false);
  await act(async () => resolveRead('denied'));
  assert.equal(button(tree, '개발용 모의 알림 보내기').props.disabled, false);
});

test('권한 취소를 발송 직전에 재확인하고 OS 설정 변경은 명시 재조회로 반영한다', async t => {
  let permission = 'granted', sends = 0;
  const notifications = { readPermission: async () => permission, requestPermission: async () => permission,
    sendMock: async () => { sends++; }, clearMock: async () => {} };
  const { tree } = await ready(t, {}, {}, { notifications, enableMockNotifications: true }); await login(tree);
  await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => button(tree, '개발용 모의 알림 보내기')?.props.disabled === false);
  permission = 'blocked';
  await act(async () => button(tree, '개발용 모의 알림 보내기').props.onPress());
  await until(() => text(tree).includes('기기 알림이 허용되지 않았습니다'));
  assert.equal(sends, 0);
  permission = 'granted';
  await act(async () => button(tree, '기기 알림 상태 다시 확인').props.onPress());
  await until(() => button(tree, '개발용 모의 알림 보내기')?.props.disabled === false);
});
test('mobile search renders fetched products rather than construction notice', async t => {
  const { tree } = await ready(t);
  await until(() => text(tree).includes('시험 고추'));
  assert.ok(button(tree, '시험 고추 상세'));
  assert.equal(text(tree).includes('앱 서비스 구축 중'), false);
});

test('existing customer session restores private cart and active reservation without another login', async t => {
  const { tree, requests } = await ready(t, { '/customer/checkout/reservations/active': 200 }, { '/auth/me': { role: 'customer' },
    '/customer/checkout/reservations/active': { id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00Z',
      quote: { totalWon: 9000, goodsWon: 6000, shippingWon: 3000, shipments: [] } } });
  await until(() => button(tree, '로그아웃')?.props.disabled === false);
  await act(async () => button(tree, '장바구니').props.onPress());
  await until(() => text(tree).includes('합계 9,000원') && text(tree).includes('예약 중'));
  assert.ok(text(tree).includes('2099. 1. 1. 오전 9:00:00까지'), '예약 만료는 한국 시간이다');
  assert.equal(/ACTIVE|2099-01-01T/.test(text(tree)), false);
  assert.equal(requests.some(([path]) => path === '/auth/login'), false);
  assert.ok(requests.some(([path]) => path === '/customer/checkout/reservations/active'));
});

test('expired unavailable or non-customer startup session never exposes private cart', async t => {
  for (const [code, actor] of [[401, undefined], [503, undefined], [200, { role: 'admin' }]]) {
    const { tree, requests, sessionSettled } = await ready(t, { '/auth/me': code }, actor ? { '/auth/me': actor } : {});
    await until(() => sessionSettled.length === 1);
    await until(() => button(tree, '장바구니')?.props.disabled === false);
    await act(async () => button(tree, '장바구니').props.onPress());
    assert.ok(text(tree).includes('구매자 로그인'));
    assert.equal(requests.some(([path]) => path === '/customer/cart'), false);
    assert.equal(button(tree, '로그아웃'), undefined);
  }
});

test('late startup expiry cannot clear a newer manual login and public search stays usable', async t => {
  let release; const held = new Promise(resolve => { release = resolve; }); t.after(() => release());
  let calls = 0;
  const { tree, requests, sessionSettled } = await ready(t, {}, {}, {}, { '/auth/me': () => ++calls === 1 ? held : undefined });
  await until(() => requests.some(([path]) => path === '/auth/me'));
  await until(() => button(tree, '검색')?.props.disabled === false);
  await login(tree);
  await act(async () => { release(); });
  await until(() => sessionSettled.length === 2);
  await until(() => button(tree, '로그아웃')?.props.disabled === false);
  await act(async () => button(tree, '장바구니').props.onPress());
  await until(() => text(tree).includes('합계 9,000원'));
});

test('late startup success cannot revive an expired private session', async t => {
  let release; const held = new Promise(resolve => { release = resolve; }); t.after(() => release());
  const { tree, requests, api, sessionSettled } = await ready(t, { '/customer/addresses': 401 }, { '/auth/me': { role: 'customer' } }, {}, { '/auth/me': held });
  await until(() => requests.some(([path]) => path === '/auth/me'));
  await act(async () => { await assert.rejects(api.addresses(), error => error.code === 'unauthorized'); release(); });
  await until(() => sessionSettled.length === 1);
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => button(tree, '장바구니').props.onPress());
  assert.ok(text(tree).includes('구매자 로그인'));
  assert.equal(requests.some(([path]) => path === '/customer/cart'), false);
});

test('late startup success cannot restore the customer after explicit logout', async t => {
  let release; const held = new Promise(resolve => { release = resolve; }); t.after(() => release());
  let calls = 0;
  const { tree, requests, sessionSettled } = await ready(t, {}, { '/auth/me': { role: 'customer' } }, {},
    { '/auth/me': () => ++calls === 1 ? held : undefined });
  await until(() => requests.some(([path]) => path === '/auth/me'));
  await login(tree);
  await act(async () => button(tree, '로그아웃').props.onPress());
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => { release(); });
  await until(() => sessionSettled.length === 2);
  assert.equal(button(tree, '로그아웃'), undefined);
  await act(async () => button(tree, '장바구니').props.onPress());
  assert.equal(requests.some(([path]) => path === '/customer/cart'), false);
});

test('catalog pagination preserves applied category seller sort and resets when a new filter is applied', async t => {
  const seller = 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299';
  const firstPage = `/catalog/products?q=&sort=price_asc&page=1&categoryId=${key}&sellerId=${seller}`;
  const items = Array.from({ length: 24 }, (_, i) => ({ productId: `qa-${i}`, title: `첫 결과 ${i}`, sellerName: '시험 농가', originLabel: 'QA', minPriceWon: 3000 }));
  const { tree, requests } = await ready(t, {}, { '/catalog/categories': [{ id: key, parentId: null, name: '채소' }],
    '/catalog/sellers': [{ id: seller, displayName: '시험 농가' }], [firstPage]: items });
  await until(() => button(tree, '분류 채소')?.props.disabled === false);
  for (const label of ['분류 채소', '농가 시험 농가', '낮은 가격순']) await act(async () => { button(tree, label).props.onPress(); });
  await act(async () => { button(tree, '검색').props.onPress(); });
  await until(() => button(tree, '상품 더 보기')?.props.disabled === false);
  await act(async () => { button(tree, '높은 가격순').props.onPress(); });
  await act(async () => { button(tree, '상품 더 보기').props.onPress(); });
  await until(() => requests.some(([path]) => path.includes('page=2')));
  const page2 = new URL(requests.find(([path]) => path.includes('page=2'))[0], 'http://qa.test').searchParams;
  assert.equal(page2.get('sort'), 'price_asc'); assert.equal(page2.get('categoryId'), key); assert.equal(page2.get('sellerId'), seller);
  await act(async () => { button(tree, '검색').props.onPress(); });
  await until(() => requests.some(([path]) => path.includes('sort=price_desc&page=1')));
  await until(() => button(tree, '검색').props.disabled === false);
  assert.equal(text(tree).includes('첫 결과 0'), false);
});
test('home renders server curation and opens recommended products and unavailable events safely', async t => {
  const item = { productId: key, title: '서버 추천 고추', sellerName: '시험 농가', originLabel: 'QA', minPriceWon: 3000 };
  const { tree, requests } = await ready(t, {}, { '/home/content': { menu: [], recommendations: [item],
    events: [{ id: key, title: '수확 기획전', description: '기간 한정', heroProduct: item, heroImageId: null }] },
    [`/home/events/${key}`]: { status: 'unavailable', message: '현재 이 기획전을 볼 수 없습니다. 전체 상품을 둘러보세요.' },
    [`/catalog/products/${key}`]: { ...item, shippingMode: 'seller_direct', description: '실제 상세', options: [], images: [] } });
  await until(() => button(tree, '홈')?.props.disabled === false);
  await act(async () => { button(tree, '홈').props.onPress(); });
  await until(() => button(tree, '추천 서버 추천 고추')?.props.disabled === false);
  await act(async () => { button(tree, '추천 서버 추천 고추').props.onPress(); });
  await until(() => text(tree).includes('실제 상세'));
  await act(async () => { button(tree, '홈').props.onPress(); });
  await until(() => button(tree, '기획전 수확 기획전')?.props.disabled === false);
  await act(async () => { button(tree, '기획전 수확 기획전').props.onPress(); });
  await until(() => text(tree).includes('현재 이 기획전을 볼 수 없습니다'));
  assert.ok(requests.some(([path]) => path === `/home/events/${key}`));
  assert.equal(button(tree, '추천 서버 추천 고추'), undefined);
});

test('taxonomy failure preserves catalog search and does not invent categories or farms', async t => {
  const { tree, requests } = await ready(t, { '/catalog/categories': 503 });
  await until(() => text(tree).includes('분류·농가를 불러오지 못했습니다'));
  assert.ok(text(tree).includes('시험 고추'));
  assert.equal(button(tree, '분류 채소'), undefined);
  await act(async () => { button(tree, '검색').props.onPress(); });
  await until(() => button(tree, '검색').props.disabled === false);
  assert.equal(requests.filter(([path]) => path.startsWith('/catalog/products?')).length, 2);
});

test('slow taxonomy never locks product search or delays home content', async t => {
  let release; const hold = new Promise(resolve => { release = resolve; }); t.after(() => release());
  const { tree } = await ready(t, {}, {}, {}, { '/catalog/categories': hold });
  await until(() => text(tree).includes('시험 고추'));
  await until(() => button(tree, '검색')?.props.disabled === false);
  assert.equal(button(tree, '시험 고추 상세').props.disabled, false);
  await act(async () => { button(tree, '홈').props.onPress(); });
  await until(() => text(tree).includes('현재 진행 중인 기획전이 없습니다.'));
  assert.equal(button(tree, '상품').props.disabled, false);
  release();
});

test('login opens signup/reset intake, rejects invalid email, and does not claim account completion', async t => {
  const { tree, requests } = await ready(t, {}, { '/auth/customer-signup/start': { status: 'accepted' }, '/auth/password-reset/start': { status: 'accepted' } });
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => { button(tree, '로그인').props.onPress(); });
  for (const label of ['가입하기', '비밀번호 찾기']) {
    assert.ok(button(tree, label), `${label} 진입 미구현`);
    await act(async () => { button(tree, label).props.onPress(); });
    await until(() => button(tree, '확인 링크 요청') !== undefined);
    assert.equal(button(tree, '확인 링크 요청').props.disabled, true);
    const field = tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '요청 이메일');
    await act(async () => { field.props.onChangeText('qa@example.invalid'); });
    await act(async () => { button(tree, '확인 링크 요청').props.onPress(); });
    await until(() => text(tree).includes('요청을 접수했습니다'));
    assert.ok(text(tree).includes('가입·비밀번호 변경 완료가 아닙니다'));
    assert.ok(!requests.some(([path]) => path.endsWith('/complete')));
    await act(async () => { button(tree, '로그인으로 돌아가기').props.onPress(); });
    await until(() => button(tree, '구매자 로그인') !== undefined);
  }
  assert.ok(requests.some(([path]) => path === '/auth/customer-signup/start'));
  assert.ok(requests.some(([path]) => path === '/auth/password-reset/start'));
});

test('deletion needs explicit acknowledgement, records request only and resets confirmation on logout', async t => {
  const { tree, requests } = await ready(t, {}, { '/customer/deletion-request': { id: key, status: 'requested' } });
  await login(tree);
  await act(async () => { button(tree, '배송지·알림').props.onPress(); });
  await until(() => button(tree, '탈퇴 요청 접수') !== undefined);
  assert.equal(button(tree, '탈퇴 요청 접수').props.disabled, true);
  assert.ok(text(tree).includes('계정은 즉시 삭제되지 않습니다'));
  await act(async () => { tree.root.findAllByType('Switch').find(x => x.props.accessibilityLabel === '탈퇴 요청 안내 확인').props.onValueChange(true); });
  await act(async () => { button(tree, '탈퇴 요청 접수').props.onPress(); });
  await until(() => text(tree).includes('탈퇴 요청이 접수되었습니다'));
  assert.equal(button(tree, '탈퇴 요청 접수').props.disabled, true);
  assert.equal(requests.filter(([path]) => path === '/customer/deletion-request').length, 1);
  await act(async () => { button(tree, '로그아웃').props.onPress(); });
  await until(() => button(tree, '구매자 로그인') !== undefined);
  assert.equal(text(tree).includes('탈퇴 요청이 접수되었습니다'), false);
});

test('unavailable signup stays retryable and never displays accepted status', async t => {
  const { tree } = await ready(t, { '/auth/customer-signup/start': 503 });
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => { button(tree, '로그인').props.onPress(); });
  await act(async () => { button(tree, '가입하기').props.onPress(); });
  await act(async () => { tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '요청 이메일').props.onChangeText('qa@example.invalid'); });
  await act(async () => { button(tree, '확인 링크 요청').props.onPress(); });
  await until(() => text(tree).includes('서버 기능을 사용할 수 없습니다'));
  assert.equal(text(tree).includes('요청을 접수했습니다'), false);
  assert.equal(button(tree, '확인 링크 요청').props.disabled, false);
});
test('existing deletion request is not reported as a new deletion; expired session clears the form', async t => {
  for (const code of [409, 401]) {
    const { tree } = await ready(t, { '/customer/deletion-request': code });
    await login(tree);
    await act(async () => { button(tree, '배송지·알림').props.onPress(); });
    await until(() => button(tree, '탈퇴 요청 접수')?.props.disabled === true);
    await act(async () => { tree.root.findAllByType('Switch').find(x => x.props.accessibilityLabel === '탈퇴 요청 안내 확인').props.onValueChange(true); });
    await act(async () => { button(tree, '탈퇴 요청 접수').props.onPress(); });
    if (code === 409) {
      await until(() => text(tree).includes('탈퇴 요청이 이미 접수되어 있습니다'));
      assert.equal(button(tree, '탈퇴 요청 접수').props.disabled, true);
    } else {
      await until(() => button(tree, '구매자 로그인') !== undefined);
      assert.equal(button(tree, '탈퇴 요청 접수'), undefined);
      assert.equal(text(tree).includes('탈퇴 요청이 접수되었습니다'), false);
    }
  }
});

test('paid shipment refund validates quantity, displays requested estimate and clears on session expiry', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID',
    fulfillment: { status: 'READY' }, lines: [{ optionId: key, productName: '시험 고추', optionName: '1kg', quantity: 2 }] }] };
  const path = `/customer/checkout/orders/${key}/refund-cases`;
  const overrides = { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order, [path]: [] };
  const { tree, requests, status } = await ready(t, {}, overrides);
  await login(tree); await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => button(tree, paidLabel)?.props.disabled === false);
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => button(tree, '발송 묶음 1 취소·환불 선택')?.props.disabled === false);
  await act(async () => button(tree, '발송 묶음 1 취소·환불 선택').props.onPress());
  const field = label => tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === label);
  await act(async () => { field('시험 고추 1kg 취소 수량').props.onChangeText('3'); field('취소 상세 사유').props.onChangeText('가상 취소'); });
  assert.equal(button(tree, '취소·환불 요청 접수').props.disabled, true);
  await act(async () => field('시험 고추 1kg 취소 수량').props.onChangeText('1'));
  overrides[path] = { id: key, status: 'REQUESTED', shipmentOrderId: key, reason: '가상 취소',
    totalRefundWon: 3000, amountFinal: false, estimateAvailable: true, lines: [], history: [] };
  await act(async () => button(tree, '취소·환불 요청 접수').props.onPress());
  await until(() => text(tree).includes('요청 접수 · 환불 완료 아님'));
  assert.deepEqual(requests.find(([p, method]) => p === path && method === 'POST')[2], {
    shipmentOrderId: key, lines: [{ optionId: key, quantity: 1 }], reasonCode: 'customer_request', reason: '가상 취소' });
  overrides[path] = [{ ...overrides[path] }];
  await act(async () => button(tree, '환불 내역 새로고침').props.onPress());
  await until(() => text(tree).includes('예상 환불액 3,000원'));
  assert.equal(text(tree).includes('환불 완료 ·'), false);
  status[path] = 401;
  await act(async () => button(tree, '환불 내역 새로고침').props.onPress());
  await until(() => text(tree).includes('구매자 로그인'));
  assert.equal(text(tree).includes('가상 취소'), false);
});

test('refund form names each product, counts what is left and shows Korean status and Korea time', async t => {
  const other = 'c243a3fc-a728-4cde-a43c-3f898c963900';
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID',
    fulfillment: { status: 'DELAYED' }, lines: [{ optionId: key, productName: '고추', optionName: '기본', quantity: 3 },
      { optionId: other, productName: '마늘', optionName: '기본', quantity: 1 }] }] };
  const past = (id, status, quantity, extra) => ({ id, status, shipmentOrderId: key, reason: '이전 요청', totalRefundWon: 0,
    amountFinal: true, estimateAvailable: true, history: [],
    lines: [{ optionId: key, productName: '고추', optionName: '기본', quantity }], ...extra });
  const path = `/customer/checkout/orders/${key}/refund-cases`;
  const { tree } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order,
    [path]: [past('a', 'REFUNDED', 1, { totalRefundWon: 3000, history: [{ toStatus: 'REFUNDED', createdAt: '2026-12-22T15:30:00.000Z' }] }),
      past('b', 'REJECTED', 3, { history: [{ toStatus: 'REJECTED', createdAt: '2026-12-22T16:00:00.000Z' }] })] });
  await login(tree); await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => button(tree, paidLabel)?.props.disabled === false);
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => button(tree, '발송 묶음 1 취소·환불 선택')?.props.disabled === false);
  await act(async () => button(tree, '발송 묶음 1 취소·환불 선택').props.onPress());
  const field = label => tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === label);
  assert.ok(field('고추 기본 취소 수량')); assert.ok(field('마늘 기본 취소 수량'));
  assert.ok(text(tree).includes('고추 기본 취소 가능 2개')); assert.ok(text(tree).includes('마늘 기본 취소 가능 1개'));
  await act(async () => { field('고추 기본 취소 수량').props.onChangeText('3'); field('취소 상세 사유').props.onChangeText('가상 취소'); });
  assert.equal(button(tree, '취소·환불 요청 접수').props.disabled, true);
  await act(async () => field('고추 기본 취소 수량').props.onChangeText('2'));
  assert.equal(button(tree, '취소·환불 요청 접수').props.disabled, false);
  const shown = text(tree);
  assert.ok(shown.includes('출고 상태 출고 지연'));
  assert.ok(shown.includes('환불 완료 · 2026. 12. 23. 오전 12:30:00'));
  assert.ok(shown.includes('요청 반려 · 2026. 12. 23. 오전 1:00:00'));
  assert.ok(shown.includes('반려되어 환불된 금액이 없습니다')); assert.equal(shown.includes('확정 환불액 0원'), false);
  assert.doesNotMatch(shown, /REFUNDED|REJECTED|DELAYED|PAID|2026-12-22T/);
});

test('every screen stays below the status bar and shrinks above the keyboard', async t => {
  const { tree } = await ready(t);
  const [frame] = tree.root.findAllByType('SafeAreaView');
  assert.equal(Object.assign({}, ...[frame.props.style].flat()).paddingTop, 24);
  const avoiding = tree.root.findByType('KeyboardAvoidingView');
  assert.equal(avoiding.props.behavior, 'padding');
  assert.equal(avoiding.findAllByType('ScrollView').length, 1);
});

test('already shipped order does not offer pre-shipment refund form', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID',
    fulfillment: { status: 'SHIPPED' }, lines: [{ optionId: key, productName: '고추', optionName: '1kg', quantity: 2, claimAvailableQuantity: 2 }] }] };
  const { tree } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order });
  await login(tree); await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => button(tree, paidLabel)?.props.disabled === false);
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => text(tree).includes('출고 상태 출고 완료'));
  assert.equal(button(tree, '발송 묶음 1 취소·환불 선택'), undefined);
  assert.ok(text(tree).includes('출고 후에는 클레임 경로'));
});

test('shipped line confirms receipt, saves pending review and submits owned claim with history pagination', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID',
    fulfillment: { status: 'SHIPPED' }, lines: [{ optionId: key, productName: '고추', optionName: '1kg', quantity: 2, claimAvailableQuantity: 2 }] }] };
  const confirmationPath = `/customer/support/confirmations/${key}/${key}`;
  const claimPath = `/customer/support/claims/${key}`;
  const overrides = { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order,
    '/customer/support/confirmations': { id: key },
    [confirmationPath]: { id: key, reviewId: null, reviewStatus: null },
    '/customer/support/reviews': { id: key, status: 'PENDING' },
    [`/customer/support/reviews/${key}`]: { id: key, body: '가상 후기', rating: 4, status: 'PENDING', images: [], events: [] },
    '/customer/support/claims': { id: key, status: 'REQUESTED' },
    [claimPath]: { id: key, status: 'SELLER_REPLIED', kind: 'RETURN', reason: '가상 파손', quantity: 1,
      messages: [{ id: 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299', authorRole: 'customer', body: '가상 파손' },
        { id: key, authorRole: 'seller', body: '가상 처리 안내' }], evidence: [], events: [] },
    '/customer/support/claims?cursor=older': { items: [], nextCursor: null },
  };
  const { tree, requests, status } = await ready(t, { [confirmationPath]: 404 }, overrides);
  await login(tree); await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => button(tree, paidLabel)?.props.disabled === false);
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => button(tree, '고추 1kg 구매확정·리뷰·클레임')?.props.disabled === false);
  await act(async () => button(tree, '고추 1kg 구매확정·리뷰·클레임').props.onPress());
  await until(() => button(tree, '구매확정') !== undefined);
  assert.equal(button(tree, '구매확정').props.disabled, true);
  await act(async () => tree.root.findAllByType('Switch').find(x => x.props.accessibilityLabel === '상품 수령 확인').props.onValueChange(true));
  status[confirmationPath] = 200;
  await act(async () => button(tree, '구매확정').props.onPress());
  await until(() => text(tree).includes('구매확정 완료'));
  const field = label => tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === label);
  await act(async () => { field('리뷰 별점').props.onChangeText('6'); field('리뷰 내용').props.onChangeText('가상 후기'); });
  assert.equal(button(tree, '리뷰 저장').props.disabled, true);
  await act(async () => field('리뷰 별점').props.onChangeText('4'));
  await act(async () => button(tree, '리뷰 저장').props.onPress());
  await until(() => text(tree).includes('리뷰 상태 검토 대기 · 공개 완료 아님'));
  await act(async () => { button(tree, '반품 요청').props.onPress(); button(tree, '파손 사유').props.onPress(); });
  await act(async () => { field('클레임 수량').props.onChangeText('1'); field('클레임 상세 사유').props.onChangeText('가상 파손'); });
  await act(async () => button(tree, '클레임 접수').props.onPress());
  await until(() => text(tree).includes('가상 처리 안내'));
  assert.ok(requests.some(([path, method, body]) => path === '/customer/support/claims' && method === 'POST' &&
    body.kind === 'RETURN' && body.reasonCode === 'damaged' && body.quantity === 1));
  overrides['/customer/support/claims'] = { items: [{ id: key, kind: 'RETURN', status: 'SELLER_REPLIED' }], nextCursor: 'older' };
  await act(async () => button(tree, '내 클레임 조회').props.onPress());
  await until(() => button(tree, '클레임 더 보기')?.props.disabled === false);
  await act(async () => button(tree, '클레임 더 보기').props.onPress());
  await until(() => requests.some(([path]) => path === '/customer/support/claims?cursor=older'));
  status['/customer/support/claims'] = 401;
  await act(async () => button(tree, '내 클레임 조회').props.onPress());
  await until(() => text(tree).includes('구매자 로그인'));
  assert.equal(text(tree).includes('가상 후기'), false); assert.equal(text(tree).includes('가상 처리 안내'), false);
});

test('confirmed claim creation followed by lost detail does not lock a cleared form as uncertain submission', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID',
    fulfillment: { status: 'SHIPPED' }, lines: [{ optionId: key, productName: '고추', optionName: '1kg', quantity: 2, claimAvailableQuantity: 2 }] }] };
  const { tree, requests } = await ready(t, { [`/customer/support/confirmations/${key}/${key}`]: 404,
    [`/customer/support/claims/${key}`]: 'disconnect' }, {
    '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order, '/customer/support/claims': { id: key, status: 'REQUESTED' } });
  await login(tree); await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => button(tree, paidLabel)?.props.disabled === false);
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => button(tree, '고추 1kg 구매확정·리뷰·클레임')?.props.disabled === false);
  await act(async () => button(tree, '고추 1kg 구매확정·리뷰·클레임').props.onPress());
  await until(() => button(tree, '클레임 접수') !== undefined);
  const reason = () => tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '클레임 상세 사유');
  await act(async () => reason().props.onChangeText('가상 접수'));
  await act(async () => button(tree, '클레임 접수').props.onPress());
  await until(() => text(tree).includes('연결하지 못했습니다.') && button(tree, '내 클레임 조회')?.props.disabled === false);
  assert.equal(requests.filter(([path, method]) => path === '/customer/support/claims' && method === 'POST').length, 1);
  assert.ok(text(tree).includes('클레임 접수 · 처리 완료 아님'));
  assert.equal(text(tree).includes('결과가 불명확하여 같은 입력'), false);
  assert.equal(reason().props.value, ''); assert.equal(reason().props.editable, true);
});

test('review attachment selection cancellation writes nothing; confirmed upload displays owned server image', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID', fulfillment: { status: 'SHIPPED' },
    lines: [{ optionId: key, productName: '고추', optionName: '1kg', quantity: 2, claimAvailableQuantity: 2 }] }] };
  const reviewPath = `/customer/support/reviews/${key}`; const uploadPath = `${reviewPath}/images`;
  let chosen;
  const overrides = { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order,
    [`/customer/support/confirmations/${key}/${key}`]: { id: key, reviewId: key, reviewStatus: 'PENDING' },
    [reviewPath]: { id: key, body: '후기', rating: 4, status: 'PENDING', images: [], events: [] },
    [uploadPath]: { id: key } };
  const { tree, requests } = await ready(t, {}, overrides, { pickAttachment: async () => chosen });
  await login(tree); await act(async () => button(tree, '주문·배송').props.onPress());
  await until(() => button(tree, paidLabel)?.props.disabled === false);
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => button(tree, '고추 1kg 구매확정·리뷰·클레임')?.props.disabled === false);
  await act(async () => button(tree, '고추 1kg 구매확정·리뷰·클레임').props.onPress());
  await until(() => button(tree, '리뷰 사진 선택')?.props.disabled === false);
  await act(async () => button(tree, '리뷰 사진 선택').props.onPress());
  await until(() => text(tree).includes('파일 선택을 취소했습니다.'));
  assert.equal(requests.filter(([p, m]) => p === uploadPath && m === 'POST').length, 0);
  chosen = { name: '시험.png', mimeType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]).buffer };
  await act(async () => button(tree, '리뷰 사진 선택').props.onPress());
  await until(() => button(tree, '리뷰 사진 업로드')?.props.disabled === false);
  overrides[reviewPath] = { ...overrides[reviewPath], images: [{ id: key, scanStatus: 'PENDING' }] };
  await act(async () => button(tree, '리뷰 사진 업로드').props.onPress());
  await until(() => text(tree).includes('서버 첨부 1건'));
  assert.ok(text(tree).includes('검사·공개·심사 완료 아님'));
  assert.deepEqual(requests.find(([p, m]) => p === uploadPath && m === 'POST')[2], [137, 80, 78, 71]);
  assert.ok(tree.root.findAllByType('Image').some(x => x.props.source.uri.endsWith(`/images/${key}/preview`)));
});

async function openSupport(t, { lines, review, claims = [], claim, pickAttachment, status = {} }) {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID', fulfillment: { status: 'SHIPPED' }, lines }] };
  const overrides = { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order,
    '/customer/support/claims': { items: claims, nextCursor: null } };
  for (const { optionId } of lines) overrides[`/customer/support/confirmations/${key}/${optionId}`] =
    { id: key, reviewId: review ? key : null, reviewStatus: review?.status ?? null };
  if (review) overrides[`/customer/support/reviews/${key}`] = review;
  if (claim) overrides[`/customer/support/claims/${key}`] = claim;
  const app = await ready(t, status, overrides, { pickAttachment });
  await login(app.tree); await act(async () => button(app.tree, '주문·배송').props.onPress());
  await until(() => button(app.tree, paidLabel)?.props.disabled === false);
  await act(async () => button(app.tree, paidLabel).props.onPress());
  const choose = async name => {
    await until(() => button(app.tree, `${name} 구매확정·리뷰·클레임`)?.props.disabled === false);
    await act(async () => button(app.tree, `${name} 구매확정·리뷰·클레임`).props.onPress());
    await until(() => text(app.tree).includes('결제 수량') && button(app.tree, '내 클레임 조회')?.props.disabled === false);
  };
  const field = label => app.tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === label);
  return { ...app, order, overrides, choose, field };
}
const chili = { optionId: key, productName: '고추', optionName: '기본', quantity: 3, claimAvailableQuantity: 2 };
const garlic = { ...chili, optionId: 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299', productName: '마늘', quantity: 1, claimAvailableQuantity: 1 };

test('support actions name the product so same-named options cannot be confused', async t => {
  const { tree, choose } = await openSupport(t, { lines: [chili, garlic] });
  await choose('마늘 기본');
  assert.ok(text(tree).includes('마늘 기본 · 결제 수량 1개'));
  assert.ok(button(tree, '고추 기본 구매확정·리뷰·클레임'));
});

test('claim quantity follows what the server says is left, also after an earlier claim', async t => {
  const { tree, order, overrides, choose, field, status } = await openSupport(t, { lines: [chili] });
  await choose('고추 기본');
  assert.ok(text(tree).includes('클레임 가능 수량 2개'));
  await act(async () => { field('클레임 상세 사유').props.onChangeText('파손'); field('클레임 수량').props.onChangeText('3'); });
  assert.equal(button(tree, '클레임 접수').props.disabled, true);
  await act(async () => field('클레임 수량').props.onChangeText('2'));
  assert.equal(button(tree, '클레임 접수').props.disabled, false);
  status['/customer/support/claims'] = 409;
  await act(async () => button(tree, '클레임 접수').props.onPress());
  await until(() => text(tree).includes('접수할 수 있는 수량이나 주문 상태가 달라졌습니다'));
  overrides[`/customer/checkout/orders/${key}`] = { ...order, shipments: [{ ...order.shipments[0], lines: [{ ...chili, claimAvailableQuantity: 0 }] }] };
  await choose('고추 기본');
  assert.ok(text(tree).includes('클레임 가능 수량 0개'));
  await act(async () => field('클레임 상세 사유').props.onChangeText('파손'));
  assert.equal(button(tree, '클레임 접수').props.disabled, true);
});

test('reviews and claims read in Korean with Korea time and the product name', async t => {
  const at = '2026-12-23T14:56:18.477Z';
  const summary = { id: key, kind: 'RETURN', status: 'SELLER_REPLIED', reasonCode: 'damaged', productName: '고추', optionName: '기본', createdAt: at };
  const { tree, choose } = await openSupport(t, { lines: [chili], claims: [summary],
    review: { id: key, body: '후기', rating: 4, status: 'APPROVED', images: [{ id: key, scanStatus: 'PASS' }], events: [] },
    claim: { ...summary, reason: '상자 파손', quantity: 1, decisionReason: null, evidence: [],
      messages: [{ id: 'm1', authorRole: 'seller', body: '확인 중입니다' }],
      events: [{ action: 'EVIDENCE_ADDED', afterStatus: 'REQUESTED', occurredAt: at }, { action: 'SELLER_REPLIED', afterStatus: 'SELLER_REPLIED', occurredAt: at }] } });
  await choose('고추 기본');
  await act(async () => { button(tree, '교환 요청').props.onPress(); button(tree, '단순 변심 사유').props.onPress(); });
  assert.ok(text(tree).includes('선택 유형 교환')); assert.ok(text(tree).includes('선택 사유 단순 변심'));
  assert.ok(text(tree).includes('내 리뷰 공개됨')); assert.ok(text(tree).includes('사진 1 · 확인됨'));
  await act(async () => button(tree, '내 클레임 조회').props.onPress());
  const row = '고추 기본 · 반품 · 판매자 답변 · 2026. 12. 23. 오후 11:56:18';
  await until(() => button(tree, row)?.props.disabled === false);
  await act(async () => button(tree, row).props.onPress());
  await until(() => text(tree).includes('판매자 · 확인 중입니다'));
  assert.ok(text(tree).includes('증빙 추가 · 2026. 12. 23. 오후 11:56:18'));
  assert.ok(text(tree).includes('고추 기본 · 반품 1개 · 파손 · 상자 파손'));
  assert.doesNotMatch(text(tree), /CLAIM|RETURN|EXCHANGE|PENDING|APPROVED|PASS|REQUESTED|SELLER_REPLIED|EVIDENCE_ADDED|damaged|change_of_mind|seller|\dT\d\d:/);
});

test('a refused photo says why', async t => {
  const review = { id: key, body: '후기', rating: 4, status: 'PENDING', images: [], events: [] };
  let bytes = new ArrayBuffer(5 * 1024 * 1024 + 1);
  const { tree, status, choose } = await openSupport(t, { lines: [chili], review,
    pickAttachment: async () => ({ name: 'big.png', mimeType: 'image/png', bytes }) });
  await choose('고추 기본');
  await act(async () => button(tree, '리뷰 사진 선택').props.onPress());
  await until(() => text(tree).includes('사진은 한 장에 5MiB까지 올릴 수 있습니다'));
  assert.equal(button(tree, '리뷰 사진 업로드').props.disabled, true);
  bytes = new Uint8Array([1]).buffer;
  await until(() => button(tree, '리뷰 사진 선택')?.props.disabled === false);
  await act(async () => button(tree, '리뷰 사진 선택').props.onPress());
  await until(() => button(tree, '리뷰 사진 업로드')?.props.disabled === false);
  for (const [code, message] of [[400, '사진 파일을 읽을 수 없습니다'], [409, '첨부 상태가 달라져 사진을 올리지 못했습니다']]) {
    status[`/customer/support/reviews/${key}/images`] = code;
    await until(() => button(tree, '리뷰 사진 업로드')?.props.disabled === false);
    await act(async () => button(tree, '리뷰 사진 업로드').props.onPress());
    await until(() => text(tree).includes(message));
  }
});

test('a hidden review shows the reason and offers neither editing nor photo upload', async t => {
  const { tree, choose, field } = await openSupport(t, { lines: [chili], pickAttachment: async () => undefined,
    review: { id: key, body: '후기', rating: 4, status: 'HIDDEN', images: [{ id: key, scanStatus: 'PASS' }],
      events: [{ action: 'HIDDEN', reason: '이전 사유' }, { action: 'HIDDEN', reason: '개인정보 포함' }] } });
  await choose('고추 기본');
  assert.ok(text(tree).includes('운영자가 숨긴 리뷰입니다')); assert.ok(text(tree).includes('숨긴 이유 개인정보 포함'));
  for (const label of ['리뷰 저장', '리뷰 사진 선택', '리뷰 사진 업로드']) assert.equal(button(tree, label), undefined, label);
  assert.equal(field('리뷰 내용'), undefined);
  assert.ok(text(tree).includes('사진 1 · 확인됨'));
});

test('held goods and shipment coupons remain identical across preview and order; returning cart invalidates preview', async t => {
  const shippingGrant = 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299';
  const held = { id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00Z', quote: {
    totalWon: 9000, goodsWon: 6000, shippingWon: 3000,
    shipments: [{ key: 'seller:qa', shippingMode: 'seller_direct', goodsWon: 6000, shippingWon: 3000, totalWon: 9000 }] } };
  const selections = { goodsCoupon: { grantId: key }, shippingCoupons: [{ shipmentKey: 'seller:qa', grantId: shippingGrant }] };
  const { tree, requests } = await ready(t, { '/customer/checkout/reservations/active': 200 }, {
    '/customer/checkout/reservations/active': held,
    '/customer/promotions/coupons': [
      { grantId: key, title: '상품 할인', rule: { kind: 'goods_discount' } },
      { grantId: shippingGrant, title: '배송 지원', rule: { kind: 'shipping_support' } }],
    [`/customer/checkout/reservations/${key}/promotions/quote`]: { ...held.quote, payableTotalWon: 4500,
      discountWon: 1500, supportWon: 3000, shipments: [{ ...held.quote.shipments[0], discountWon: 1500, supportWon: 3000, payableTotalWon: 4500 }] },
    '/customer/checkout/orders': { id: key, status: 'PENDING_PAYMENT', payableWon: 4500, shipments: [] },
  });
  await login(tree); await act(async () => button(tree, '장바구니').props.onPress());
  await until(() => button(tree, '상품 쿠폰 상품 할인')?.props.disabled === false);
  await act(async () => button(tree, '상품 쿠폰 상품 할인').props.onPress());
  await act(async () => button(tree, '발송 묶음 1 쿠폰 배송 지원').props.onPress());
  assert.equal(button(tree, '주문 생성').props.disabled, true);
  await act(async () => button(tree, '혜택 재견적').props.onPress());
  await until(() => button(tree, '주문 생성')?.props.disabled === false);
  assert.ok(text(tree).includes('4,500원'));
  await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => button(tree, '장바구니')?.props.disabled === false);
  await act(async () => button(tree, '장바구니').props.onPress());
  await until(() => button(tree, '혜택 재견적')?.props.disabled === false);
  assert.equal(button(tree, '주문 생성').props.disabled, true, 'base quote must not revalidate selected benefits');
  await act(async () => button(tree, '혜택 재견적').props.onPress());
  await until(() => button(tree, '주문 생성')?.props.disabled === false);
  await act(async () => button(tree, '주문 생성').props.onPress());
  await until(() => requests.some(([path, method]) => path === '/customer/checkout/orders' && method === 'POST'));
  await until(() => text(tree).includes('주문 결제 대기 · 4,500원'));
  assert.equal(/PENDING_PAYMENT|seller:qa/.test(text(tree)), false, '내부 상태와 발송 구분값은 화면에 내지 않는다');
  assert.deepEqual(requests.find(([path]) => path.endsWith('/promotions/quote'))[2], selections);
  const input = requests.find(([path, method]) => path === '/customer/checkout/orders' && method === 'POST')[2];
  assert.deepEqual(input.selections, selections); assert.equal(input.expectedPayableWon, 4500);
});

test('coupon change and failed preview cannot reuse an earlier payable amount', async t => {
  const path = `/customer/checkout/reservations/${key}/promotions/quote`;
  const { tree, status } = await ready(t, { '/customer/checkout/reservations/active': 200 }, {
    '/customer/checkout/reservations/active': { id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00Z',
      quote: { totalWon: 9000, goodsWon: 6000, shippingWon: 3000, shipments: [] } },
    [path]: { totalWon: 9000, payableTotalWon: 8000, discountWon: 1000, supportWon: 0, shipments: [] },
  });
  await login(tree); await act(async () => button(tree, '장바구니').props.onPress());
  await until(() => button(tree, '혜택 재견적')?.props.disabled === false);
  const input = () => tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '상품 할인 쿠폰 코드');
  await act(async () => input().props.onChangeText('VALID'));
  await act(async () => button(tree, '혜택 재견적').props.onPress());
  await until(() => button(tree, '주문 생성')?.props.disabled === false);
  status[path] = 409;
  await act(async () => button(tree, '혜택 재견적').props.onPress());
  await until(() => text(tree).includes('다시 조회해 주세요.'));
  assert.equal(button(tree, '주문 생성').props.disabled, true);
  assert.equal(text(tree).includes('서버 확인 결제금액 8,000원'), false);
  await act(async () => input().props.onChangeText('CHANGED'));
  assert.equal(button(tree, '주문 생성').props.disabled, true);
});

test('favorite list supports detail, removal and hides private items on session expiry', async t => {
  const overrides = {
    '/customer/favorites': [{ productId: key, title: '내 찜 고추', published: true, saleStopped: false }],
    '/customer/restock-subscriptions': [],
    [`/catalog/products/${key}`]: { productId: key, title: '내 찜 고추', description: '설명', options: [], images: [] },
  };
  const { tree, requests, status } = await ready(t, {}, overrides);
  await login(tree);
  assert.ok(button(tree, '찜·재입고'), '찜·재입고 메뉴 미구현');
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => button(tree, '내 찜 고추 상세')?.props.disabled === false);
  await act(async () => button(tree, '내 찜 고추 상세').props.onPress());
  await until(() => button(tree, '찜 해제')?.props.disabled === false);
  assert.equal(button(tree, '찜 추가'), undefined);
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => button(tree, '내 찜 고추 찜 제거')?.props.disabled === false);
  overrides['/customer/favorites'] = [];
  await act(async () => button(tree, '상품').props.onPress());
  await until(() => button(tree, '시험 고추 상세')?.props.disabled === false);
  await act(async () => button(tree, '시험 고추 상세').props.onPress());
  await until(() => button(tree, '찜 추가')?.props.disabled === false);
  overrides['/customer/favorites'] = [{ productId: key, title: '내 찜 고추', published: true, saleStopped: false }];
  await act(async () => button(tree, '찜 추가').props.onPress());
  await until(() => text(tree).includes('찜에 저장했습니다.'));
  assert.ok(requests.some(([path, method]) => path === `/customer/favorites/${key}` && method === 'PUT'));
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => button(tree, '내 찜 고추 찜 제거')?.props.disabled === false);
  overrides['/customer/favorites'] = [];
  await act(async () => button(tree, '내 찜 고추 찜 제거').props.onPress());
  await until(() => text(tree).includes('찜한 상품이 없습니다.'));
  assert.ok(requests.some(([path, method]) => path === `/customer/favorites/${key}` && method === 'DELETE'));
  overrides['/customer/favorites'] = [{ productId: key, title: '비공개 내 찜', published: false, saleStopped: true }];
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => text(tree).includes('비공개 내 찜'));
  assert.equal(button(tree, '비공개 내 찜 상세').props.disabled, true);
  status['/customer/favorites'] = 401;
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => text(tree).includes('구매자 로그인'));
  assert.equal(text(tree).includes('비공개 내 찜'), false);
});

test('sold-out option requests restock then cancellation refreshes server state', async t => {
  const overrides = {
    [`/catalog/products/${key}`]: { productId: key, title: '시험 고추', description: '설명', saleStopped: false,
      images: [], options: [{ id: key, name: '품절 1kg', priceWon: 3000, sellableQuantity: 0 }] },
    '/customer/favorites': [], '/customer/restock-subscriptions': [],
  };
  const { tree, requests } = await ready(t, {}, overrides);
  await login(tree);
  await act(async () => button(tree, '시험 고추 상세').props.onPress());
  await until(() => button(tree, '품절 1kg 재입고 신청')?.props.disabled === false);
  await act(async () => button(tree, '품절 1kg 재입고 신청').props.onPress());
  await until(() => text(tree).includes('재입고 신청을 저장했습니다.'));
  assert.ok(requests.some(([path, method, body]) => path === '/customer/restock-subscriptions' && method === 'POST' &&
    body.productId === key && body.optionId === key));
  overrides['/customer/restock-subscriptions'] = [{ id: key, productId: key, title: '시험 고추', optionName: '품절 1kg',
    status: 'active', optionState: 'sold_out', currentOptionId: key, saleStopped: false }];
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => button(tree, '시험 고추 품절 1kg 재입고 취소')?.props.disabled === false);
  overrides['/customer/restock-subscriptions'][0].status = 'cancelled';
  await act(async () => button(tree, '시험 고추 품절 1kg 재입고 취소').props.onPress());
  await until(() => text(tree).includes('신청 취소됨'));
  assert.equal(button(tree, '시험 고추 품절 1kg 재입고 취소'), undefined);
  assert.ok(requests.some(([path, method]) => path === `/customer/restock-subscriptions/${key}` && method === 'DELETE'));
});
const productPath = `/catalog/products/${key}`;
const soldOut = { productId: key, title: '시험 고추', description: '설명', saleStopped: false,
  images: [], options: [{ id: key, name: '기본', priceWon: 3000, sellableQuantity: 0 }] };
const saved = { productId: key, title: '시험 고추', published: true, saleStopped: false };
const waiting = { id: key, productId: key, title: '시험 고추', optionName: '기본', status: 'active',
  optionState: 'sold_out', currentOptionId: key, saleStopped: false };
const openEngagement = async tree => { await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => button(tree, '찜·재입고')?.props.disabled === false); };
const openPepper = async tree => { await act(async () => button(tree, '시험 고추 상세').props.onPress());
  await until(() => button(tree, '기본 담기') && button(tree, '상품').props.disabled === false); };

for (const [name, path, failed, falseEmpty, shown] of [
  ['찜', '/customer/favorites', '찜한 상품을 불러오지 못했습니다.', '찜한 상품이 없습니다.', '시험 고추 · 기본'],
  ['재입고', '/customer/restock-subscriptions', '재입고 신청을 불러오지 못했습니다.', '재입고 신청이 없습니다.', '시험 고추 찜 제거'],
]) test(`${name} 조회 실패를 빈 목록으로 알리지 않고 조회된 다른 목록은 보여 준다`, async t => {
  const { tree, status } = await ready(t, {}, { '/customer/favorites': [saved], '/customer/restock-subscriptions': [waiting] });
  await login(tree);
  status[path] = 503;
  await openEngagement(tree);
  assert.ok(text(tree).includes(failed), text(tree));
  assert.equal(text(tree).includes(falseEmpty), false);
  assert.ok(text(tree).includes(shown) || button(tree, shown), '조회된 목록');
  delete status[path];
  await openEngagement(tree);
  assert.equal(text(tree).includes(failed), false);
  assert.ok(button(tree, '시험 고추 찜 제거') && text(tree).includes('시험 고추 · 기본'));
});

test('한 목록만 만료 응답이어도 다른 개인 목록을 화면에 남기지 않는다', async t => {
  const { tree } = await ready(t, { '/customer/favorites': 401 }, { '/customer/restock-subscriptions': [waiting] });
  await login(tree);
  await act(async () => button(tree, '찜·재입고').props.onPress());
  await until(() => text(tree).includes('구매자 로그인') && button(tree, '로그인')?.props.disabled === false);
  assert.equal(text(tree).includes('시험 고추 · 기본'), false);
});

test('재입고 신청 목록에서 품절 상품을 열고 비공개 상품은 열지 않는다', async t => {
  const overrides = { [productPath]: soldOut, '/customer/restock-subscriptions': [waiting] };
  const { tree } = await ready(t, {}, overrides);
  await login(tree);
  await openEngagement(tree);
  assert.ok(button(tree, '시험 고추 기본 상품 보기'), '품절 상품 이동');
  await act(async () => button(tree, '시험 고추 기본 상품 보기').props.onPress());
  await until(() => button(tree, '기본 담기'));
  await until(() => button(tree, '찜·재입고')?.props.disabled === false);
  overrides['/customer/restock-subscriptions'] = [{ ...waiting, title: null, optionState: 'unpublished' }];
  await openEngagement(tree);
  assert.ok(button(tree, '현재 비공개 상품 기본 재입고 취소'));
  assert.equal(button(tree, '현재 비공개 상품 기본 상품 보기'), undefined);
});

test('옵션 이름이 같은 재입고 신청은 상품 이름으로 취소 단추를 구분한다', async t => {
  const second = 'a243a3fc-a728-4cde-a43c-3f898c963901';
  const { tree, requests } = await ready(t, {}, { '/customer/restock-subscriptions':
    [waiting, { ...waiting, id: second, productId: second, title: '시험 감자' }] });
  await login(tree);
  await openEngagement(tree);
  assert.ok(button(tree, '시험 고추 기본 재입고 취소') && button(tree, '시험 감자 기본 재입고 취소'));
  await act(async () => button(tree, '시험 감자 기본 재입고 취소').props.onPress());
  await until(() => requests.some(([path, method]) => method === 'DELETE' && path === `/customer/restock-subscriptions/${second}`));
});

test('상품 화면은 저장된 찜을 알리고 그 자리에서 해제한다', async t => {
  const overrides = { [productPath]: soldOut, '/customer/favorites': [saved] };
  const { tree, requests } = await ready(t, {}, overrides);
  await login(tree); await openPepper(tree);
  assert.ok(button(tree, '찜 해제'), '찜 상태 미표시'); assert.equal(button(tree, '찜 추가'), undefined);
  overrides['/customer/favorites'] = [];
  await act(async () => button(tree, '찜 해제').props.onPress());
  await until(() => button(tree, '찜 추가')?.props.disabled === false);
  assert.ok(text(tree).includes('찜에서 제거했습니다.'));
  assert.ok(requests.some(([path, method]) => path === `/customer/favorites/${key}` && method === 'DELETE'));
});

test('상품 화면은 신청 중인 재입고를 알리고 그 자리에서 취소한다', async t => {
  const overrides = { [productPath]: soldOut, '/customer/restock-subscriptions':
    [waiting, { ...waiting, id: 'other', productId: 'other' }] };
  const { tree, requests } = await ready(t, {}, overrides);
  await login(tree); await openPepper(tree);
  assert.equal(button(tree, '기본 재입고 신청'), undefined);
  assert.ok(text(tree).includes('기본 재입고 신청 중'));
  overrides['/customer/restock-subscriptions'] = [{ ...waiting, status: 'cancelled' }];
  await act(async () => button(tree, '기본 재입고 취소').props.onPress());
  await until(() => button(tree, '기본 재입고 신청')?.props.disabled === false);
  assert.ok(text(tree).includes('재입고 신청을 취소했습니다.'));
  assert.deepEqual(requests.filter(([, method]) => method === 'DELETE').map(([path]) => path), [`/customer/restock-subscriptions/${key}`]);
});

test('재고가 들어온 상품에서도 남은 재입고 신청을 취소할 수 있다', async t => {
  const { tree } = await ready(t, {}, { [productPath]: { ...soldOut, options: [{ ...soldOut.options[0], sellableQuantity: 5 }] },
    '/customer/restock-subscriptions': [{ ...waiting, optionState: 'available' }] });
  await login(tree); await openPepper(tree);
  assert.equal(button(tree, '기본 재입고 취소')?.props.disabled, false);
  assert.equal(button(tree, '기본 담기').props.disabled, false);
});

test('찜·재입고 상태를 모르면 추측하지 않고 상품은 보여 주며 다시 확인할 수 있다', async t => {
  const { tree, status } = await ready(t, {}, { [productPath]: { ...soldOut, options: [{ ...soldOut.options[0], sellableQuantity: 5 }] },
    '/customer/favorites': [saved] });
  await login(tree);
  status['/customer/favorites'] = 503;
  await openPepper(tree);
  assert.equal(button(tree, '기본 담기').props.disabled, false);
  assert.ok(text(tree).includes('찜·재입고 상태를 확인하지 못했습니다.'));
  assert.equal(button(tree, '찜 추가'), undefined); assert.equal(button(tree, '찜 해제'), undefined);
  delete status['/customer/favorites'];
  await act(async () => button(tree, '찜·재입고 상태 다시 확인').props.onPress());
  await until(() => button(tree, '찜 해제')?.props.disabled === false);
});

test('상품을 여는 중 로그인이 만료되어도 공개 상품은 계속 볼 수 있다', async t => {
  const { tree, status } = await ready(t, {}, { [productPath]: soldOut });
  await login(tree);
  status['/customer/favorites'] = 401;
  await openPepper(tree);
  assert.ok(text(tree).includes('설명')); assert.ok(button(tree, '로그인'));
  assert.equal(button(tree, '찜 추가').props.disabled, false);
});

test('비로그인 고객이 상품을 열 때 개인 목록을 조회하지 않는다', async t => {
  const { tree, requests } = await ready(t, {}, { [productPath]: soldOut });
  await until(() => button(tree, '시험 고추 상세')?.props.disabled === false);
  await openPepper(tree);
  assert.ok(button(tree, '찜 추가') && button(tree, '기본 재입고 신청'));
  assert.equal(requests.some(([path]) => /favorites|restock/.test(path)), false);
});

test('찜 저장 뒤 확인만 실패하면 저장된 사실을 알린다', async t => {
  const { tree, status } = await ready(t, {}, { [productPath]: soldOut });
  await login(tree); await openPepper(tree);
  status['/customer/favorites'] = 503;
  await act(async () => button(tree, '찜 추가').props.onPress());
  await until(() => text(tree).includes('변경은 저장됐지만 결과를 확인하지 못했습니다.'));
});

test('판매 중지 상품은 이유를 알리고 구매 수량으로 표시하지 않는다', async t => {
  const { tree } = await ready(t, {}, { [productPath]: { ...soldOut, saleStopped: true } });
  await login(tree); await openPepper(tree);
  assert.ok(text(tree).includes('판매가 중지된 상품입니다. 새로 구매할 수 없습니다.'));
  assert.equal(text(tree).includes('판매 가능 0개'), false);
  assert.equal(button(tree, '기본 담기').props.disabled, true);
});
const place = { id: key, label: '집', recipientName: '받는 이', phone: '010-0000-1111', postalCode: '04524',
  line1: '가상로 1', line2: '101호', isDefault: true };
const second = { ...place, id: 'a243a3fc-a728-4cde-a43c-3f898c963901', label: '회사', line1: '가상로 2', isDefault: false };
const input = (tree, label) => tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === label);
const toggle = (tree, label) => tree.root.findAllByType('Switch').find(x => x.props.accessibilityLabel === label);
const openProfile = async tree => { await act(async () => button(tree, '배송지·알림').props.onPress());
  await until(() => button(tree, '배송지·알림')?.props.disabled === false); };
const fillAddress = async (tree, changes = {}) => act(async () => {
  for (const [label, value] of Object.entries({ '배송지 이름': '집', '받는 사람': '받는 이', '연락처': '010-0000-1111',
    '우편번호': '04524', '주소': '가상로 1', '상세 주소': '101호', ...changes })) input(tree, label).props.onChangeText(value);
});
const tap = async (tree, label) => { await act(async () => button(tree, label).props.onPress());
  await until(() => button(tree, '상품').props.disabled === false); };
const sent = (requests, method, path = '/customer/addresses') => requests.filter(r => r[1] === method && r[0].startsWith(path));

test('배송지 목록은 기본 표시와 받는 사람·주소를 보이고 연락처는 가린다', async t => {
  const { tree } = await ready(t, {}, { '/customer/addresses': [place, second] });
  await login(tree); await openProfile(tree);
  for (const part of ['집 · 기본', '회사', '받는 이', '***-***-1111', '04524 가상로 1 101호']) assert.ok(text(tree).includes(part), part);
  assert.equal(text(tree).includes('회사 · 기본'), false); assert.equal(text(tree).includes('010-0000-1111'), false);
});

test('배송지가 없으면 빈 안내를 보이고 첫 배송지만 기본으로 권한다', async t => {
  const overrides = { '/customer/addresses': [] };
  const { tree, requests } = await ready(t, {}, overrides);
  await login(tree); await openProfile(tree);
  assert.ok(text(tree).includes('저장된 배송지가 없습니다.'));
  assert.equal(toggle(tree, '기본 배송지로 설정')?.props.value, true);
  await fillAddress(tree); overrides['/customer/addresses'] = [place]; await tap(tree, '배송지 저장');
  assert.equal(toggle(tree, '기본 배송지로 설정').props.value, false);
  await fillAddress(tree, { '배송지 이름': '회사' }); await tap(tree, '배송지 저장');
  assert.deepEqual(sent(requests, 'POST').map(r => [r[2].label, r[2].isDefault]), [['집', true], ['회사', false]]);
});

test('잘못된 배송지는 고칠 칸을 알리고 서버로 보내지 않는다', async t => {
  const { tree, requests } = await ready(t);
  await login(tree); await openProfile(tree);
  for (const [changes, expected] of [[{ '배송지 이름': ' ' }, "'배송지 이름' 칸을 입력해 주세요."],
    [{ '우편번호': '0452' }, '우편번호는 숫자 5자리로 입력해 주세요.'],
    [{ '연락처': '12345' }, '연락처는 010-1234-5678처럼 입력해 주세요.'],
    [{ '상세 주소': '가'.repeat(201) }, "'상세 주소' 칸은 200자까지 입력할 수 있습니다."]]) {
    await fillAddress(tree, changes); await tap(tree, '배송지 저장');
    assert.ok(text(tree).includes(expected), expected);
  }
  assert.equal(sent(requests, 'POST').length, 0); assert.equal(input(tree, '배송지 이름').props.value, '집');
});

test('배송지를 고치면 그 배송지만 바꾸고 취소하면 보내지 않는다', async t => {
  const { tree, requests } = await ready(t, {}, { '/customer/addresses': [place, second] });
  await login(tree); await openProfile(tree);
  await tap(tree, '회사 수정');
  assert.equal(input(tree, '연락처').props.value, '010-0000-1111'); assert.equal(toggle(tree, '기본 배송지로 설정').props.value, false);
  await tap(tree, '수정 취소'); assert.equal(input(tree, '배송지 이름').props.value, '');
  await tap(tree, '회사 수정');
  await act(async () => { input(tree, '주소').props.onChangeText('가상로 9'); toggle(tree, '기본 배송지로 설정').props.onValueChange(true); });
  await tap(tree, '수정 저장');
  const { id, ...values } = second;
  assert.deepEqual(sent(requests, 'PUT'), [[`/customer/addresses/${id}`, 'PUT', { ...values, line1: '가상로 9', isDefault: true }]]);
  assert.ok(text(tree).includes('배송지를 수정했습니다.')); assert.equal(sent(requests, 'POST').length, 0);
  assert.ok(button(tree, '배송지 저장'));
});

test('이름이 같은 배송지는 주소로 단추를 구분한다', async t => {
  const { tree, requests } = await ready(t, {}, { '/customer/addresses': [place, { ...second, label: '집' }] });
  await login(tree); await openProfile(tree);
  assert.ok(button(tree, '집 가상로 1 수정'), '같은 이름 구분');
  await tap(tree, '집 가상로 2 삭제'); await tap(tree, '집 가상로 2 삭제 확인');
  assert.deepEqual(sent(requests, 'DELETE').map(r => r[0]), [`/customer/addresses/${second.id}`]);
});

test('배송지 삭제는 확인한 뒤에만 보낸다', async t => {
  const overrides = { '/customer/addresses': [place, second] };
  const { tree, requests } = await ready(t, {}, overrides);
  await login(tree); await openProfile(tree);
  await tap(tree, '회사 삭제'); assert.equal(sent(requests, 'DELETE').length, 0);
  assert.ok(text(tree).includes('이미 주문한 상품의 배송지는 바뀌지 않습니다.'));
  await tap(tree, '회사 삭제 취소'); assert.equal(button(tree, '회사 삭제 확인'), undefined);
  await tap(tree, '회사 삭제'); overrides['/customer/addresses'] = [place]; await tap(tree, '회사 삭제 확인');
  assert.deepEqual(sent(requests, 'DELETE').map(r => r[0]), [`/customer/addresses/${second.id}`]);
  assert.ok(text(tree).includes('배송지를 삭제했습니다.')); assert.equal(button(tree, '회사 수정'), undefined);
});

test('다른 기기에서 지운 배송지를 고치면 목록을 새로 읽고 알린다', async t => {
  const overrides = { '/customer/addresses': [place, second] };
  const { tree } = await ready(t, { [`/customer/addresses/${second.id}`]: 404 }, overrides);
  await login(tree); await openProfile(tree); await tap(tree, '회사 수정');
  overrides['/customer/addresses'] = [place]; await tap(tree, '수정 저장');
  assert.ok(text(tree).includes('이미 삭제된 배송지입니다.')); assert.equal(button(tree, '회사 수정'), undefined);
});

test('배송지 저장 뒤 목록 조회만 실패하면 저장된 사실을 알리고 입력을 비운다', async t => {
  let posted = false;
  const { tree, status } = await ready(t, {}, {}, {}, { '/customer/addresses': async req => {
    if (req.method === 'POST') posted = true;
    else if (posted) status['/customer/addresses'] = 'disconnect';
  } });
  await login(tree); await openProfile(tree); await fillAddress(tree); await tap(tree, '배송지 저장');
  assert.ok(text(tree).includes('배송지를 저장했습니다. 목록을 새로 불러오지 못했으니 배송지·알림을 다시 눌러 주세요.'), text(tree));
  assert.equal(input(tree, '배송지 이름').props.value, '');
});

test('배송지 조회 실패를 빈 목록으로 알리지 않고 수신 설정은 보여 준다', async t => {
  const { tree } = await ready(t, { '/customer/addresses': 503 }, { '/customer/preferences': { marketingEmail: true, marketingSms: false, push: false } });
  await login(tree); await openProfile(tree);
  assert.ok(text(tree).includes('배송지를 불러오지 못했습니다.')); assert.equal(text(tree).includes('저장된 배송지가 없습니다.'), false);
  assert.equal(toggle(tree, '이메일 수신 동의').props.value, true);
});

test('수신 설정을 모르면 꺼짐으로 보이거나 저장하지 않고 다시 불러올 수 있다', async t => {
  const { tree, status, requests } = await ready(t, { '/customer/preferences': 503 },
    { '/customer/preferences': { marketingEmail: true, marketingSms: true, push: true } });
  await login(tree); await openProfile(tree);
  assert.ok(text(tree).includes('수신 설정을 불러오지 못했습니다.')); assert.ok(text(tree).includes('집'));
  assert.equal(toggle(tree, '이메일 수신 동의'), undefined); assert.equal(button(tree, '수신 설정 저장'), undefined);
  delete status['/customer/preferences']; await tap(tree, '수신 설정 다시 불러오기');
  assert.equal(toggle(tree, '이메일 수신 동의').props.value, true);
  assert.equal(sent(requests, 'PUT', '/customer/preferences').length, 0);
});

test('장바구니는 기본 배송지를 표시하고 조회하지 못한 배송지를 없다고 하지 않는다', async t => {
  const { tree, status } = await ready(t, { '/customer/addresses': 503, '/customer/checkout/reservations/active': 200 }, {
    '/customer/addresses': [place, second],
    '/customer/checkout/reservations/active': { id: key, status: 'ACTIVE', expiresAt: '2999-01-01T00:00:00Z',
      quote: { totalWon: 9000, goodsWon: 6000, shippingWon: 3000, shipments: [] } } });
  await login(tree); await tap(tree, '장바구니');
  assert.equal(text(tree).includes('배송지를 먼저 저장해 주세요'), false);
  delete status['/customer/addresses']; await tap(tree, '장바구니');
  assert.ok(button(tree, '선택됨 · 집 (기본) 가상로 1'), text(tree)); assert.ok(button(tree, '회사 가상로 2'));
});
test('login is validated by customer session before cart displays server quote', async t => {
  const { tree, requests } = await ready(t);
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => { button(tree, '로그인').props.onPress(); });
  await act(async () => {
    tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '이메일').props.onChangeText('qa@example.test');
    tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '비밀번호').props.onChangeText('Test-passphrase-1014');
  });
  await act(async () => { button(tree, '구매자 로그인').props.onPress(); });
  await until(() => text(tree).includes('로그아웃') && button(tree, '장바구니')?.props.disabled === false);
  await act(async () => { button(tree, '장바구니').props.onPress(); });
  await until(() => text(tree).includes('9,000원'));
  assert.ok(requests.some(([path]) => path === '/auth/me'));
  assert.ok(requests.some(([path]) => path === '/customer/cart/quote'));
});
test('session expiry removes previously displayed private quote and order controls', async t => {
  const { tree, status } = await ready(t);
  await until(() => button(tree, '로그인')?.props.disabled === false);
  await act(async () => { button(tree, '로그인').props.onPress(); });
  await act(async () => {
    tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '이메일').props.onChangeText('qa@example.test');
    tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '비밀번호').props.onChangeText('Test-passphrase-1014');
  });
  await act(async () => { button(tree, '구매자 로그인').props.onPress(); });
  await until(() => text(tree).includes('로그아웃') && button(tree, '장바구니')?.props.disabled === false);
  await act(async () => { button(tree, '장바구니').props.onPress(); });
  await until(() => text(tree).includes('9,000원') && button(tree, '주문·배송')?.props.disabled === false,
    () => text(tree));
  status['/customer/cart'] = 401;
  await act(async () => { button(tree, '장바구니').props.onPress(); });
  await until(() => text(tree).includes('로그인이 만료'));
  assert.equal(text(tree).includes('9,000원'), false);
  assert.equal(button(tree, '주문 생성'), undefined);
  assert.ok(button(tree, '구매자 로그인'));
});
test('returning customer restores owned active hold and can release it', async t => {
  const activePath = '/customer/checkout/reservations/active';
  const { tree, requests } = await ready(t, { [activePath]: 200 }, { [activePath]: {
    id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00.000Z',
    quote: { goodsWon: 6000, shippingWon: 3000, totalWon: 9000, shipments: [] },
  } });
  await login(tree);
  await act(async () => { button(tree, '장바구니').props.onPress(); });
  await until(() => button(tree, '예약 해제')?.props.disabled === false);
  assert.ok(requests.some(([path]) => path === activePath));
  assert.ok(text(tree).includes('예약 중 · 2099. 1. 1. 오전 9:00:00까지'));
});
test('older paid order lookup never overwrites current held checkout', async t => {
  const activePath = '/customer/checkout/reservations/active';
  const oldId = 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299';
  const { tree } = await ready(t, { [activePath]: 200 }, {
    [activePath]: { id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00.000Z',
      quote: { totalWon: 9000, goodsWon: 6000, shippingWon: 3000, shipments: [] } },
    '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem({ id: oldId, status: 'PAID', payableWon: 10000 })], nextCursor: null },
    [`/customer/checkout/orders/${oldId}`]: { id: oldId, status: 'PAID', payableWon: 10000, shipments: [] },
  });
  await login(tree);
  await act(async () => { button(tree, '장바구니').props.onPress(); });
  await until(() => button(tree, '주문 생성')?.props.disabled === false);
  await act(async () => { button(tree, '주문·배송').props.onPress(); });
  await until(() => button(tree, paidLabel.replace('9,000원', '10,000원'))?.props.disabled === false);
  await act(async () => { button(tree, paidLabel.replace('9,000원', '10,000원')).props.onPress(); });
  await until(() => text(tree).includes('주문 결제 완료'));
  await until(() => button(tree, '장바구니')?.props.disabled === false);
  await act(async () => { button(tree, '장바구니').props.onPress(); });
  await until(() => button(tree, '주문 생성')?.props.disabled === false);
  assert.equal(text(tree).includes('10,000원'), false);
});
test('question history exposes next cursor rather than hiding older answers', async t => {
  const { tree, requests } = await ready(t, {}, {
    '/customer/support/questions': { items: [{ id: key, status: 'OPEN', body: '첫 페이지 문의' }], nextCursor: 'old-cursor' },
    '/customer/support/questions?cursor=old-cursor': { items: [{ id: 'old', status: 'ANSWERED', body: '오래된 답변 문의' }], nextCursor: null },
  });
  await login(tree);
  await act(async () => { button(tree, '내 문의').props.onPress(); });
  await until(() => button(tree, '문의 더 보기')?.props.disabled === false);
  await act(async () => { button(tree, '문의 더 보기').props.onPress(); });
  await until(() => text(tree).includes('오래된 답변 문의'));
  assert.ok(requests.some(([path]) => path === '/customer/support/questions?cursor=old-cursor'));
});
test('paid or expired checkout refresh frees cart controls for another purchase', async t => {
  for (const finalStatus of ['PAID', 'EXPIRED']) {
    const id = 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299';
    const active = { id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00.000Z',
      quote: { goodsWon: 6000, shippingWon: 3000, totalWon: 9000, shipments: [] } };
    const overrides = { '/customer/checkout/reservations': active,
      [`/customer/checkout/reservations/${key}`]: active,
      '/customer/checkout/orders': { id, status: 'PENDING_PAYMENT', payableWon: 9000, shipments: [] },
      [`/customer/checkout/orders/${id}`]: { id, status: finalStatus, payableWon: 9000, shipments: [] } };
    const { tree } = await ready(t, {}, overrides);
    await login(tree);
    await act(async () => { button(tree, '장바구니').props.onPress(); });
    await until(() => button(tree, '재고 예약')?.props.disabled === false);
    await act(async () => { button(tree, '재고 예약').props.onPress(); });
    await until(() => button(tree, '주문 생성')?.props.disabled === false);
    await act(async () => { button(tree, '주문 생성').props.onPress(); });
    await until(() => button(tree, '주문 상태 재조회')?.props.disabled === false);
    await act(async () => { button(tree, '주문 상태 재조회').props.onPress(); });
    await until(() => button(tree, '1kg 수량 늘리기')?.props.disabled === false);
    assert.equal(button(tree, '재고 예약').props.disabled, false);
    assert.equal(text(tree).includes('PENDING_PAYMENT'), false);
  }
});
test('logout without a connection says it failed, stays signed in and can be retried', async t => {
  const { tree, status } = await ready(t, { '/auth/logout': 'disconnect' });
  await login(tree);
  await act(async () => { button(tree, '로그아웃').props.onPress(); });
  await until(() => text(tree).includes('로그아웃하지 못했습니다'));
  assert.equal(button(tree, '구매자 로그인'), undefined);
  await until(() => button(tree, '로그아웃')?.props.disabled === false);
  delete status['/auth/logout'];
  await act(async () => { button(tree, '로그아웃').props.onPress(); });
  await until(() => button(tree, '구매자 로그인') !== undefined);
  assert.equal(text(tree).includes('로그아웃하지 못했습니다'), false);
});
test('logout removes the prior account email from login input', async t => {
  const { tree } = await ready(t);
  await login(tree);
  await act(async () => { button(tree, '로그아웃').props.onPress(); });
  await until(() => button(tree, '구매자 로그인') !== undefined);
  assert.equal(tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '이메일').props.value, '');
});
test('pagination keeps applied search distinct from an unsubmitted draft', async t => {
  const items = Array.from({ length: 24 }, (_, i) => ({ productId: `qa-${i}`, title: `시험 ${i}`, sellerName: '농가', originLabel: 'QA', minPriceWon: 3000 }));
  const { tree, requests } = await ready(t, {}, { '/catalog/products?q=&sort=latest&page=1': items });
  await until(() => button(tree, '상품 더 보기')?.props.disabled === false);
  await act(async () => { tree.root.findAllByType('TextInput').find(x => x.props.accessibilityLabel === '상품명·판매자 검색').props.onChangeText('다른 검색'); });
  await act(async () => { button(tree, '상품 더 보기').props.onPress(); });
  await until(() => requests.some(([path]) => path.startsWith('/catalog/products?') && new URL(path, 'http://qa.test').searchParams.get('page') === '2'));
  const query = new URL(requests.at(-1)[0], 'http://qa.test').searchParams;
  assert.equal(query.get('q'), '');
});

const deviceId = '55555555-5555-4555-8555-555555555555';
const pushItem = (change = {}) => ({ id: deviceId, provider: 'expo', platform: 'android', registeredAt: '2026-12-24T00:00:00.000Z', current: true, ...change });
async function pushScreen(t, { devices = [], available = true, acquire = async () => ({ installationId: key, token: 'ExponentPushToken[test-only_abcdefghij]' }),
  status = {}, preferences } = {}) {
  const lists = { '/customer/push-devices': { available, devices }, ...(preferences ? { '/customer/preferences': preferences } : {}) };
  let open;
  const push = { acquire, onOpen: (listener) => { open = listener; return () => { open = undefined; }; } };
  const view = await ready(t, { '/auth/me': 200, ...status }, lists, { push });
  await until(() => button(view.tree, '배송지·알림')?.props.disabled === false && button(view.tree, '로그아웃'));
  await act(async () => button(view.tree, '배송지·알림').props.onPress());
  await until(() => text(view.tree).includes('이 기기 푸시 등록 ·') && !text(view.tree).includes('확인 중') && button(view.tree, '배송지 저장')?.props.disabled === false);
  const sent = (method) => view.requests.filter(([url, used]) => url.startsWith('/customer/push-devices') && used === method);
  return { ...view, lists, sent, opened: (screen) => act(async () => open(screen)), press: (label) => act(async () => button(view.tree, label).props.onPress()) };
}

test('기기 푸시는 고객이 누를 때만 등록하고 상태와 해제를 보여 준다', async (t) => {
  const { tree, lists, sent, press } = await pushScreen(t);
  assert.ok(text(tree).includes('이 기기 푸시 등록 · 등록 안 됨')); assert.equal(sent('POST').length, 0);
  lists['/customer/push-devices'].devices.push(pushItem());
  await press('이 기기 등록'); await until(() => text(tree).includes('이 기기를 등록했습니다.'));
  assert.deepEqual(sent('POST')[0][2], { provider: 'expo', platform: 'android', installationId: key, token: 'ExponentPushToken[test-only_abcdefghij]' });
  assert.ok(text(tree).includes('이 기기 푸시 등록 · 등록됨')); assert.ok(!text(tree).includes('ExponentPushToken')); assert.equal(button(tree, '이 기기 등록'), undefined);
  lists['/customer/push-devices'].devices.length = 0; lists[`/customer/push-devices/${deviceId}`] = { id: deviceId };
  await press('이 기기 등록 해제'); await until(() => text(tree).includes('기기 등록을 해제했습니다.'));
  assert.equal(sent('DELETE').length, 1); assert.ok(text(tree).includes('이 기기 푸시 등록 · 등록 안 됨'));
});

test('설정 부족·권한 없음·받기 실패를 구분하고 서버에 보내지 않는다', async (t) => {
  let reason = 'setup_required';
  const { tree, sent, press } = await pushScreen(t, { acquire: async () => { throw Error(reason); } });
  for (const [code, words] of [['setup_required', '푸시 연결 설정이 없어'], ['permission_required', 'Android 알림 권한을 먼저'], ['token_unavailable', '푸시 정보를 받지 못했습니다']]) {
    reason = code; await press('이 기기 등록'); await until(() => text(tree).includes(words));
  }
  assert.equal(sent('POST').length, 0);
});

test('서버 설정이 없거나 조회에 실패하면 등록됨이나 빈 상태로 보이지 않는다', async (t) => {
  const off = await pushScreen(t, { available: false });
  assert.ok(text(off.tree).includes('서버의 푸시 등록 기능이 꺼져 있습니다')); assert.equal(button(off.tree, '이 기기 등록'), undefined);
  const down = await pushScreen(t, { status: { '/customer/push-devices': 503 } });
  assert.ok(text(down.tree).includes('이 기기 푸시 등록 · 확인하지 못함')); assert.equal(button(down.tree, '이 기기 등록'), undefined);
  down.status['/customer/push-devices'] = 200; await down.press('등록 상태 다시 확인'); await until(() => text(down.tree).includes('등록 안 됨'));
});

test('다른 계정에 등록된 기기는 이유를 알리고, 다른 로그인의 기기도 해제할 수 있다', async (t) => {
  const { tree, lists, status, press, sent } = await pushScreen(t, { devices: [pushItem({ current: false })] });
  assert.ok(text(tree).includes('다른 로그인에 등록된 기기 1대')); lists[`/customer/push-devices/${deviceId}`] = { id: deviceId };
  status['/customer/push-devices'] = 409; await press('이 기기 등록'); await until(() => text(tree).includes('다른 계정에 등록된 기기입니다.'));
  status['/customer/push-devices'] = 200; await press('등록 상태 다시 확인'); await until(() => button(tree, '다른 기기 1 등록 해제'));
  lists['/customer/push-devices'].devices.length = 0; await press('다른 기기 1 등록 해제'); await until(() => text(tree).includes('기기 등록을 해제했습니다.'));
  assert.equal(sent('DELETE').length, 1);
});

test('앱에서 푸시 동의를 켜고 끄되 저장 전에는 바뀌지 않고 기기 등록과 따로 둔다', async (t) => {
  const { tree, requests, press, sent } = await pushScreen(t, { preferences: { marketingEmail: true, marketingSms: false, push: false } });
  const consent = () => tree.root.findAllByType('Switch').find((item) => item.props.accessibilityLabel === '푸시 수신 동의');
  assert.equal(consent().props.value, false); await act(async () => consent().props.onValueChange(true));
  assert.equal(requests.filter(([url, method]) => url === '/customer/preferences' && method === 'PUT').length, 0);
  await press('수신 설정 저장'); await until(() => text(tree).includes('서버 수신 설정을 저장했습니다.'));
  assert.deepEqual(requests.find(([url, method]) => url === '/customer/preferences' && method === 'PUT')[2], { marketingEmail: true, marketingSms: false, push: true });
  assert.equal(sent('POST').length, 0);
});

test('알림을 누르면 주문 화면을 연다', async (t) => {
  const { tree, lists, opened, requests } = await pushScreen(t); lists['/customer/checkout/orders?status=PAID&limit=20'] = { items: [], nextCursor: null };
  await opened('orders'); await until(() => requests.some(([url]) => url.startsWith('/customer/checkout/orders')));
  assert.ok(!text(tree).includes('이 기기 푸시 등록'));
});

const pgIds = { order: '11111111-1111-4111-8111-111111111111', attempt: '22222222-2222-4222-8222-222222222222', flow: 'T'.repeat(43) };
async function pgScreen(t, { status = {}, holds = {}, initialUrl } = {}) {
  let listener; const urls = []; const order = { id: pgIds.order, status: 'PENDING_PAYMENT', payableWon: 9000, expiresAt: '2026-12-24T03:00:00.000Z', shipments: [] };
  const attempt = { id: pgIds.attempt, status: 'PENDING', amountWon: 9000 }; const reservation = { id: key, status: 'ACTIVE', expiresAt: new Date(Date.now() + 600000).toISOString(), quote: { totalWon: 9000, goodsWon: 6000, shippingWon: 3000, shipments: [] } };
  const answers = { '/customer/checkout/reservations/active': reservation, '/customer/checkout/orders': order, [`/customer/checkout/orders/${pgIds.order}`]: order, [`/customer/checkout/orders/${pgIds.order}/payment-attempts/${pgIds.attempt}`]: attempt,
    '/payments/pg-mock/start': { status: 'ready', transactionId: pgIds.flow, attempt, expiresAt: new Date(Date.now() + 300000).toISOString(), mockOnly: true, authorizeUrl: `http://127.0.0.1:9091/payments/pg-mock/authorize#transactionId=${pgIds.flow}&decisionTicket=${'D'.repeat(43)}` },
    '/payments/pg-mock/complete': { attempt, mockOnly: true }, '/payments/pg-mock/reconcile': { attempt, mockOnly: true }, '/payments/pg-mock/cancel': { status: 'cancelled', mockOnly: true } };
  const s = await ready(t, { '/customer/checkout/reservations/active': 200, ...status }, answers, (api) => ({ enableMockPayment: true, pgMock: {
    flow: createPgMockFlow({ api, createKey: () => key, randomBytes: () => randomBytes(32), digest: async (value) => createHash('sha256').update(value).digest(), openUrl: async (url) => urls.push(url) }),
    subscribe: (handler) => { listener = handler; if (initialUrl) handler(initialUrl); return () => { listener = undefined; }; } } }), holds);
  const press = (label) => act(async () => button(s.tree, label).props.onPress());
  const sent = (name) => s.requests.filter(([url]) => url === `/payments/pg-mock/${name}`);
  const back = (tail = `code=${'C'.repeat(43)}`) => act(async () => listener(`owoolmall-dev://payments/pg-mock/return#transactionId=${pgIds.flow}&state=${sent('start').at(-1)[2].state}&${tail}`));
  const toOrder = async () => {
    await login(s.tree); await until(() => button(s.tree, '장바구니')?.props.disabled === false); await press('장바구니'); await until(() => button(s.tree, '주문 생성')?.props.disabled === false);
    await press('주문 생성'); await until(() => button(s.tree, 'PG 브라우저 모의 결제')?.props.disabled === false);
  };
  const pay = async () => { await press('PG 브라우저 모의 결제'); await until(() => button(s.tree, 'PG 결제 취소')); };
  return { ...s, urls, order, attempt, press, sent, back, toOrder, pay, emit: (url) => act(async () => listener(url)) };
}

test('PG 모의 결제는 다른 화면에서 돌아와도 조회한 결과로만 주문 확정을 알린다', async (t) => {
  const s = await pgScreen(t); await s.toOrder(); await s.pay(); assert.equal(s.urls.length, 1);
  for (const label of ['PG 브라우저 모의 결제', '모의 결제 승인', '재고 예약']) assert.equal(button(s.tree, label).props.disabled, true, label);
  await s.press('상품'); await until(() => button(s.tree, '검색')?.props.disabled === false);
  s.attempt.status = 'APPROVED'; s.order.status = 'PAID'; await s.back(); await until(() => text(s.tree).includes('승인과 주문 확정을 확인했습니다'));
  assert.equal(s.sent('complete').length, 1); await s.back(); assert.equal(s.sent('complete').length, 1); assert.ok(text(s.tree).includes('승인과 주문 확정을 확인했습니다'));
  await s.press('장바구니'); await until(() => button(s.tree, '재고 예약')); assert.equal(button(s.tree, 'PG 브라우저 모의 결제'), undefined);
});

test('PG 모의 결제 거절과 취소 뒤에는 같은 주문으로 다시 결제할 수 있다', async (t) => {
  const s = await pgScreen(t); await s.toOrder(); await s.pay(); s.attempt.status = 'DECLINED'; await s.back(); await until(() => text(s.tree).includes('거절됐습니다'));
  await until(() => button(s.tree, 'PG 브라우저 모의 결제')?.props.disabled === false); await s.pay(); await s.press('PG 결제 취소'); await until(() => text(s.tree).includes('취소했습니다'));
  assert.equal(s.sent('cancel').length, 1); assert.equal(button(s.tree, 'PG 브라우저 모의 결제').props.disabled, false);
});

test('PG 결제 처리 결과를 모르면 재확인 버튼으로 저장된 결과만 다시 적용한다', async (t) => {
  const s = await pgScreen(t, { status: { '/payments/pg-mock/complete': 503 } }); await s.toOrder(); await s.pay(); await s.back(); await until(() => button(s.tree, '서버 처리 재확인'));
  assert.ok(!text(s.tree).includes('주문 확정을 확인했습니다')); s.attempt.status = 'APPROVED'; s.order.status = 'PAID'; await until(() => button(s.tree, '서버 처리 재확인')?.props.disabled === false);
  await s.press('서버 처리 재확인'); await until(() => text(s.tree).includes('승인과 주문 확정을 확인했습니다')); assert.equal(s.sent('complete').length, 1); assert.equal(s.sent('reconcile').length, 1);
});

test('PG 복귀로 새로 켜진 앱은 완료를 보내지 않고 주문 확인을 안내한다', async (t) => {
  const s = await pgScreen(t, { initialUrl: `owoolmall-dev://payments/pg-mock/return#transactionId=${pgIds.flow}&state=${'S'.repeat(43)}&code=${'C'.repeat(43)}` });
  await until(() => text(s.tree).includes('이어받을 수 없습니다')); assert.equal(s.sent('complete').length, 0); await s.emit('owoolmall-dev://auth/kakao-mock/return#x=1'); assert.equal(s.sent('complete').length, 0);
});

test('로그아웃은 기다리던 PG 결제를 먼저 취소하고 늦은 복귀를 버린다', async (t) => {
  const s = await pgScreen(t); await s.toOrder(); await s.pay(); await s.press('로그아웃'); await until(() => button(s.tree, '로그인'));
  const names = s.requests.map(([url]) => url); assert.ok(names.indexOf('/payments/pg-mock/cancel') < names.indexOf('/auth/logout')); await s.back(); assert.equal(s.sent('complete').length, 0); assert.ok(!text(s.tree).includes('주문 확정을 확인했습니다'));
});
test('내 문의는 상태와 답변 작성자를 한국어로 보여 준다', async t => {
  const answered = { id: key, productId: key, status: 'ANSWERED', body: '보관 방법 문의' };
  const { tree } = await ready(t, {}, {
    '/customer/support/questions': { items: [answered, { ...answered, id: 'open', status: 'OPEN', body: '배송 문의' }], nextCursor: null },
    [`/customer/support/questions/${key}`]: { ...answered, messages: [{ id: 'm', authorRole: 'seller', body: '서늘한 곳에 두세요' }] },
  });
  await login(tree);
  await act(async () => { button(tree, '내 문의').props.onPress(); });
  await until(() => button(tree, '답변 완료 · 보관 방법 문의')?.props.disabled === false);
  assert.ok(button(tree, '답변 대기 · 배송 문의'));
  await act(async () => button(tree, '답변 완료 · 보관 방법 문의').props.onPress());
  await until(() => text(tree).includes('판매자 · 서늘한 곳에 두세요'));
  assert.equal(/OPEN|ANSWERED|seller/.test(text(tree)), false);
});
test('결제 완료 주문 목록은 상품과 주문 시각으로 구분한다', async t => {
  const { tree } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [{ id: key, status: 'PAID',
    createdAt: '2026-12-24T16:00:00.000Z', payableWon: 9000, productSummary: { productName: '시험 고추', optionName: '1kg', lineCount: 2 } }], nextCursor: null } });
  await login(tree);
  await act(async () => { button(tree, '주문·배송').props.onPress(); });
  await until(() => button(tree, '시험 고추 1kg 외 1개 품목 · 2026. 12. 25. 오전 1:00:00 · 9,000원'));
});
test('환불된 클레임은 환불 금액을 보여 준다', async t => {
  const claim = { id: key, kind: 'CLAIM', status: 'REFUNDED', shipmentOrderId: key, reasonCode: 'damaged', productName: '시험 고추', optionName: '1kg',
    createdAt: '2026-12-24T16:00:00.000Z', reason: '파손', quantity: 1, decisionReason: '확인', goodsRefundWon: 4500, messages: [], evidence: [], events: [] };
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID', fulfillment: { status: 'SHIPPED' }, lines: [] }] };
  const { tree } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [paidItem(order)], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order, '/customer/support/claims': { items: [claim], nextCursor: null }, [`/customer/support/claims/${key}`]: claim });
  await login(tree);
  await act(async () => { button(tree, '주문·배송').props.onPress(); });
  await until(() => button(tree, paidLabel));
  await act(async () => button(tree, paidLabel).props.onPress());
  await until(() => button(tree, '내 클레임 조회')?.props.disabled === false);
  await act(async () => button(tree, '내 클레임 조회').props.onPress());
  await until(() => tree.root.findAllByType('Pressable').some(x => x.props.accessibilityLabel?.includes('환불 완료 ·')));
  await act(async () => tree.root.findAllByType('Pressable').find(x => x.props.accessibilityLabel?.includes('환불 완료 ·')).props.onPress());
  await until(() => text(tree).includes('환불 금액 4,500원'));
});
const activePath = '/customer/checkout/reservations/active';
const pendingId = 'bf66b7c1-b0f6-4346-8333-d42ee1c8e299';
const heldView = (change = {}) => ({ id: key, status: 'ACTIVE', expiresAt: '2099-01-01T00:00:00.000Z', pendingOrderId: null,
  quote: { totalWon: 9000, goodsWon: 6000, shippingWon: 3000,
    shipments: [{ key: 'seller:qa', shippingMode: 'seller_direct', goodsWon: 6000, shippingWon: 3000, totalWon: 9000 }] }, ...change });
const pendingOrder = { id: pendingId, status: 'PENDING_PAYMENT', payableWon: 8000, expiresAt: '2099-01-01T00:00:00.000Z', shipments: [] };

test('앱을 다시 켜거나 로그아웃한 뒤에도 서버가 알려 준 결제 대기 주문을 이어서 결제한다', async t => {
  const { tree, requests } = await ready(t, { [activePath]: 200 }, { [activePath]: heldView({ pendingOrderId: pendingId }),
    [`/customer/checkout/orders/${pendingId}`]: pendingOrder,
    [`/customer/checkout/orders/${pendingId}/payment-attempts`]: { status: 'DECLINED', mockOnly: true } }, { enableMockPayment: true });
  const check = async () => {
    await login(tree); await tap(tree, '장바구니');
    assert.ok(text(tree).includes('주문 결제 대기 · 8,000원'), text(tree));
    assert.ok(text(tree).includes('서버 확인 결제금액 8,000원'));
    assert.equal(button(tree, '주문 생성').props.disabled, true); assert.equal(button(tree, '예약 해제').props.disabled, true);
  };
  await check(); await tap(tree, '로그아웃'); await check();
  await tap(tree, '모의 결제 승인');
  assert.ok(requests.some(([path, method]) => method === 'POST' && path === `/customer/checkout/orders/${pendingId}/payment-attempts`));
});

test('결제 대기 주문을 읽지 못하면 같은 예약으로 새 주문을 만들지 않는다', async t => {
  const { tree } = await ready(t, { [activePath]: 200, [`/customer/checkout/orders/${pendingId}`]: 503 },
    { [activePath]: heldView({ pendingOrderId: pendingId }) });
  await login(tree); await tap(tree, '장바구니');
  assert.ok(text(tree).includes('서버 기능을 사용할 수 없습니다.'));
  assert.equal(button(tree, '주문 생성').props.disabled, true);
});

test('재고 예약이 이미 있던 예약을 돌려주면 그 결제 대기 주문도 되찾는다', async t => {
  const { tree } = await ready(t, {}, { '/customer/checkout/reservations': heldView({ pendingOrderId: pendingId }),
    [`/customer/checkout/reservations/${key}`]: heldView({ pendingOrderId: pendingId }), [`/customer/checkout/orders/${pendingId}`]: pendingOrder });
  await login(tree); await tap(tree, '장바구니'); await tap(tree, '재고 예약');
  assert.ok(text(tree).includes('주문 결제 대기 · 8,000원'), text(tree));
});

test('예약 해제·담기·주문·결제가 막히면 서버가 알려 준 까닭을 보여 준다', async t => {
  const { tree, status, overrides } = await ready(t, { [activePath]: 200 }, { [activePath]: heldView(),
    [`/catalog/products/${key}`]: { ...soldOut, options: [{ ...soldOut.options[0], sellableQuantity: 5 }] } }, { enableMockPayment: true });
  const refuse = (path, reason) => { status[path] = 409; overrides[path] = { status: 'conflict', reason }; };
  await login(tree); await openPepper(tree);
  refuse(`/customer/cart/items/${key}`, 'Active reservation exists'); await tap(tree, '기본 담기');
  assert.ok(text(tree).includes('이미 예약한 재고가 있습니다.'), text(tree));
  await tap(tree, '장바구니');
  refuse(`/customer/checkout/reservations/${key}`, 'Pending order exists'); await tap(tree, '예약 해제');
  assert.ok(text(tree).includes('결제를 기다리는 주문이 있어 예약을 해제할 수 없습니다.'));
  refuse('/customer/checkout/orders', 'Shipping unavailable'); await tap(tree, '주문 생성');
  assert.ok(text(tree).includes('선택한 배송지로는 배송할 수 없습니다.'));
  overrides[activePath] = heldView({ pendingOrderId: pendingId }); overrides[`/customer/checkout/orders/${pendingId}`] = pendingOrder;
  await tap(tree, '장바구니');
  refuse(`/customer/checkout/orders/${pendingId}/payment-attempts`, 'Reservation cancelled'); await tap(tree, '모의 결제 승인');
  assert.ok(text(tree).includes('예약이 취소되어 이 주문은 결제할 수 없습니다.'));
});

test('쿠폰을 쓸 수 없는 까닭과 발송 묶음을 알려 준다', async t => {
  const path = `/customer/checkout/reservations/${key}/promotions/quote`;
  const { tree, status, overrides } = await ready(t, { [activePath]: 200 }, { [activePath]: heldView() });
  await login(tree); await tap(tree, '장바구니');
  const conflict = detail => ({ status: 'promotion_quote_conflict', shipmentKey: null, ...detail });
  for (const [code, body, expected] of [
    [409, conflict({ reason: 'minimum', minimumWon: 30000 }), '상품 할인 쿠폰: 대상 상품을 30,000원 이상 담아야 합니다.'],
    [409, conflict({ reason: 'ended', shipmentKey: 'seller:qa' }), '발송 묶음 1 배송 지원: 사용 기간이 끝났습니다.'],
    [409, conflict({ reason: 'stopped' }), '운영자가 중지한'], [409, conflict({ reason: 'not_started' }), '아직 사용 기간이 아닙니다'],
    [409, conflict({ reason: 'used' }), '횟수를 넘었습니다'], [409, conflict({ reason: 'sold_out' }), '모두 사용됐습니다'],
    [409, conflict({ reason: 'not_eligible' }), '쿠폰 대상 상품이 없습니다'], [409, conflict({ reason: 'reservation' }), '재고 예약이 끝났습니다'],
    [409, conflict({ reason: 'product' }), '상품 판매 상태가 바뀌었습니다'], [409, conflict({ reason: 'new_reason' }), '다시 조회해 주세요'],
    [404, {}, '없는 코드이거나'], [429, { status: 'promotion_code_limited' }, '여러 번 입력해 잠시 막혔습니다'],
  ]) {
    status[path] = code; overrides[path] = body; await tap(tree, '혜택 재견적');
    assert.ok(text(tree).includes(expected), `${expected}\n${text(tree)}`);
    assert.equal(/seller:qa|new_reason/.test(text(tree)), false);
  }
});

const openPaid = async (tree, order) => { await tap(tree, '주문·배송');
  await act(async () => input(tree, '본인 주문 번호').props.onChangeText(order.id)); await tap(tree, '주문·배송 조회'); };

test('지연 사유와 고객 안내를 함께 보이고 결제 전 출고 상태를 우리말로 보인다', async t => {
  const shipment = (id, fulfillment) => ({ id, status: 'PAID', payableWon: 0, lines: [], fulfillment });
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [
    shipment('a', { status: 'DELAYED', delayedReason: '수확 지연', customerMessage: '다음 주에 보냅니다' }),
    shipment('b', { status: 'PAYMENT_PENDING', delayedReason: null, customerMessage: null })] };
  const { tree } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order });
  await login(tree); await openPaid(tree, order);
  for (const part of ['지연 사유 수확 지연', '다음 주에 보냅니다', '출고 상태 결제 대기']) assert.ok(text(tree).includes(part), part);
  assert.equal(text(tree).includes('PAYMENT_PENDING'), false);
});

test('환불 반려 사유와 이미 출고된 발송의 거절 까닭을 보여 준다', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID', fulfillment: { status: 'READY' },
    lines: [{ optionId: key, productName: '고추', optionName: '기본', quantity: 1 }] }] };
  const path = `/customer/checkout/orders/${key}/refund-cases`;
  const refund = { id: 'a', status: 'REJECTED', shipmentOrderId: key, reason: '변심', decisionReason: '이미 포장을 마쳤습니다', totalRefundWon: 0,
    amountFinal: true, estimateAvailable: true, history: [], lines: [] };
  const { tree, status, overrides } = await ready(t, {}, { '/customer/checkout/orders?status=PAID&limit=20': { items: [], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order, [path]: [refund, { ...refund, id: 'b', decisionReason: null }] });
  await login(tree); await openPaid(tree, order);
  assert.equal(text(tree).split('반려 사유 ').length, 2); assert.ok(text(tree).includes('반려 사유 이미 포장을 마쳤습니다'));
  await tap(tree, '발송 묶음 1 취소·환불 선택');
  await act(async () => { input(tree, '고추 기본 취소 수량').props.onChangeText('1'); input(tree, '취소 상세 사유').props.onChangeText('변심'); });
  status[path] = 409; overrides[path] = { status: 'refund_conflict', reason: 'Shipment already shipped' };
  await tap(tree, '취소·환불 요청 접수');
  assert.ok(text(tree).includes('이미 출고된 발송이라 취소할 수 없습니다.'));
});

for (const label of ['기본 담기', '찜 추가', '문의 접수']) test(`로그인하지 않고 ${label}를 누르면 안내하고 로그인한 뒤 보던 상품으로 돌아온다`, async t => {
  const { tree, status, overrides } = await ready(t, {}, { [productPath]: { ...soldOut, options: [{ ...soldOut.options[0], sellableQuantity: 5 }] },
    '/customer/favorites': [saved] });
  await until(() => button(tree, '시험 고추 상세')?.props.disabled === false); await openPepper(tree);
  await act(async () => { input(tree, '상품 문의').props.onChangeText('보관 방법'); input(tree, '담을 수량').props.onChangeText('2'); });
  await tap(tree, label);
  assert.ok(text(tree).includes('로그인 후 이용할 수 있습니다.'), text(tree));
  const submit = async () => { await act(async () => { input(tree, '이메일').props.onChangeText('qa@example.test'); input(tree, '비밀번호').props.onChangeText('Test-passphrase-1014'); });
    await tap(tree, '구매자 로그인'); };
  status['/auth/login'] = 401; await submit();
  assert.ok(text(tree).includes('이메일과 비밀번호를 확인해 주세요.')); assert.equal(input(tree, '이메일').props.value, 'qa@example.test');
  delete status['/auth/login']; delete overrides['/auth/login']; await submit();
  await until(() => button(tree, '찜 해제')?.props.disabled === false, () => text(tree));
  assert.equal(input(tree, '상품 문의').props.value, '보관 방법'); assert.equal(input(tree, '담을 수량').props.value, '2');
});

test('로그인하지 않고 다른 화면으로 옮기면 나중 로그인은 상품 목록에서 시작한다', async t => {
  const { tree } = await ready(t, {}, { [productPath]: soldOut });
  await until(() => button(tree, '시험 고추 상세')?.props.disabled === false); await openPepper(tree);
  await tap(tree, '기본 재입고 신청'); assert.ok(text(tree).includes('로그인 후 이용할 수 있습니다.'));
  await tap(tree, '상품'); await login(tree);
  assert.ok(button(tree, '검색')); assert.equal(button(tree, '기본 담기'), undefined);
});

test('적던 문의는 같은 상품에만 남고 다른 상품을 열면 비운다', async t => {
  const other = { ...soldOut, productId: pendingId, title: '시험 감자' };
  const { tree } = await ready(t, {}, { '/catalog/products?q=&sort=latest&page=1': [soldOut, other].map(item => ({ ...item, minPriceWon: 3000 })),
    [productPath]: soldOut, [`/catalog/products/${pendingId}`]: other });
  await login(tree); await openPepper(tree);
  await act(async () => input(tree, '상품 문의').props.onChangeText('고추 문의'));
  await tap(tree, '상품'); await openPepper(tree); assert.equal(input(tree, '상품 문의').props.value, '고추 문의');
  await tap(tree, '상품'); await tap(tree, '시험 감자 상세');
  assert.ok(text(tree).includes('시험 감자')); assert.equal(input(tree, '상품 문의').props.value, '');
});

for (const [menu, path, failed, empty, blank] of [
  ['장바구니', '/customer/cart', '장바구니를 불러오지 못했습니다.', '장바구니가 비어 있습니다.', []],
  ['주문·배송', '/customer/checkout/orders?status=PAID&limit=20', '주문을 불러오지 못했습니다.', '결제 완료 주문이 없습니다.', { items: [], nextCursor: null }],
  ['내 문의', '/customer/support/questions', '문의를 불러오지 못했습니다.', '접수한 문의가 없습니다.', { items: [], nextCursor: null }],
  ['상품', '/catalog/products?q=&sort=latest&page=1', '상품을 불러오지 못했습니다.', '판매 가능한 상품이 없습니다.', []],
]) test(`${menu} 화면은 읽는 중이거나 읽지 못했을 때 비었다고 하지 않는다`, async t => {
  const holds = {}; const { tree, status } = await ready(t, {}, { [path]: blank }, {}, holds);
  await login(tree); await tap(tree, menu);
  assert.ok(text(tree).includes(empty)); assert.equal(text(tree).includes(failed), false);
  let release; holds[path] = new Promise(resolve => { release = resolve; }); t.after(() => release());
  await act(async () => button(tree, menu).props.onPress());
  assert.equal(text(tree).includes(empty), false, '읽는 중'); assert.equal(text(tree).includes(failed), false);
  status[path] = 503; release(); await until(() => button(tree, menu).props.disabled === false);
  assert.ok(text(tree).includes(failed), text(tree)); assert.equal(text(tree).includes(empty), false);
});

test('확인 스위치 옆에 무엇을 켜는지 보인다', async t => {
  const order = { id: key, status: 'PAID', payableWon: 9000, shipments: [{ id: key, status: 'PAID', fulfillment: { status: 'SHIPPED' },
    lines: [{ optionId: key, productName: '고추', optionName: '기본', quantity: 1, claimAvailableQuantity: 1 }] }] };
  const { tree } = await ready(t, { [`/customer/support/confirmations/${key}/${key}`]: 404 }, { '/customer/checkout/orders?status=PAID&limit=20': { items: [], nextCursor: null },
    [`/customer/checkout/orders/${key}`]: order });
  const beside = label => toggle(tree, label).parent.findAllByType('Text').map(node => node.props.children);
  await login(tree); await openProfile(tree); assert.deepEqual(beside('탈퇴 요청 안내 확인'), ['탈퇴 요청 안내 확인']);
  await openPaid(tree, order); await tap(tree, '고추 기본 구매확정·리뷰·클레임');
  assert.deepEqual(beside('상품 수령 확인'), ['상품 수령 확인']);
});
