// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w39fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150039-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W39 order check', { profileId });
const page = task.page('p1');
const section = 'section[aria-labelledby="pending-order-title"]';

async function session(name, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[name], password: c.password, role }) });
  assert.ok(response.ok, `${name} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const cookies = Object.fromEntries(await Promise.all([['customer', 'customer'], ['sellerA', 'seller'],
  ['sellerB', 'seller'], ['owool', 'seller'], ['admin', 'admin']].map(async ([name, role]) => [name, await session(name, role)])));
async function call(who, path, body) {
  const response = await fetch(`${api}${path}`, { ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    headers: { cookie: cookies[who], origin: web, 'content-type': 'application/json', 'idempotency-key': randomUUID() } });
  const result = await response.json().catch(() => null);
  assert.ok(response.ok, `${who} ${path} ${response.status} ${JSON.stringify(result)}`);
  return result;
}
const order = (id) => call('customer', `/customer/checkout/orders/${id}`);
async function move(who, shipmentId, body) {
  const { version } = await call(who, `/fulfillment/seller/shipments/${shipmentId}`);
  return call(who, `/fulfillment/seller/shipments/${shipmentId}/transitions`, { expectedVersion: version, ...body });
}
async function refund(orderId, shipmentId, optionId, quantity) {
  const made = await call('customer', `/customer/checkout/orders/${orderId}/refund-cases`, {
    shipmentOrderId: shipmentId, lines: [{ optionId, quantity }], reasonCode: 'customer_request', reason: '가상 시험 취소' });
  return call('admin', `/refunds/admin/cases/${made.id}/decision`, { decision: 'approve', reason: '출고 전 확인',
    preShipmentConfirmed: true, preShipmentEvidence: 'ADMIN_CONFIRMED_NOT_DISPATCHED',
    lines: [{ optionId, restockMode: 'none' }] });
}

async function login(name) {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', 'customer');
  await page.fill('#login-email', c[name]);
  await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit());
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
const listed = () => page.waitForFunction((selector) => {
  const shown = document.querySelector(selector)?.innerText ?? '';
  return shown.includes('주문 목록 새로고침') && !shown.includes('불러오는 중') && !shown.includes('확인하는 중') &&
    !document.querySelector(`${selector} button`).disabled;
}, section, { timeout: 30000 });
const click = (label) => page.evaluate(([selector, value]) => [...document.querySelectorAll(`${selector} button`)]
  .find(({ innerText }) => innerText.includes(value)).click(), [section, label]);
const items = () => page.evaluate((selector) => [...document.querySelectorAll(`${selector} .refund-case-button`)]
  .map(({ innerText }) => innerText), section);
const opened = (id) => page.waitForFunction(([selector, value]) => {
  const shown = document.querySelector(selector).innerText;
  return shown.includes(`주문 번호 ${value}`) && !shown.includes('확인하는 중');
}, [section, id], { timeout: 30000 });
async function open() {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await page.waitForSelector('#pending-order-id', { timeout: 60000 });
  await listed();
  // 주문 목록은 두 건씩 나누고, 주문 조회에만 실패·지연을 흉내 낸다
  await page.evaluate(() => {
    const real = window.fetch; window.w39 = { mode: '', slow: '', limit: '' };
    window.fetch = async (url, init) => {
      const list = /\/customer\/checkout\/orders\?/.test(String(url));
      if (!list && !/\/customer\/checkout\/orders\/[^/?]+$/.test(String(url))) return real(url, init);
      if (window.w39.mode === '503') return new Response('{}', { status: 503 });
      if (window.w39.mode === 'lost') throw new TypeError('Failed to fetch');
      const response = await real(list && window.w39.limit ? String(url).replace('limit=20', `limit=${window.w39.limit}`) : url, init);
      if (window.w39.slow && String(url).includes(window.w39.slow)) await new Promise((done) => { setTimeout(done, 1500); });
      return response;
    };
  });
}
const text = () => page.evaluate((selector) => document.querySelector(selector).innerText, section);
async function submit(id) {
  await page.fill('#pending-order-id', id);
  await page.evaluate((selector) => document.querySelector(`${selector} form`).requestSubmit(), section);
}
async function look(id, name) {
  await submit(id);
  await opened(id.trim());
  // 어느 상태든 상품·받는 분이 보이고 영문 코드와 내부 번호는 없어야 한다
  const shown = await text();
  has(shown, 'fulfillment-', '1개', '받는 분 가상고객 · ', '서울시 가상구 테스트로 1');
  assert.doesNotMatch(shown, /READY|PACKING|DELAYED|SHIPPED|CANCELLED|PAYMENT_|_CORRECT|seller_direct|owool_ful|01000000000/);
  if (name) {
    await page.evaluate((selector) => document.querySelector(selector).scrollIntoView({ block: 'start' }), section);
    await page.screenshot({ path: `${evidence}/${name}.png` });
    observations[name] = await text();
  }
  return text();
}
async function failure(id, name) {
  await submit(id);
  await page.waitForFunction((selector) => document.querySelector(`${selector} > [role="alert"]`), section, { timeout: 30000 });
  observations[name] = await page.evaluate((selector) => document.querySelector(`${selector} > [role="alert"]`).innerText, section);
  assert.equal(await page.evaluate((selector) => document.querySelectorAll(`${selector} .customer-shipment-list`).length, section), 0);
}
const has = (value, ...needles) => { for (const needle of needles) assert.ok(value.includes(needle), `${needle} in ${value}`); };

// 1. 처음 들어온 고객이 주문을 찾는 방법
await login('customer');
await open();
observations.firstVisit = await text();
assert.equal((await items()).length, 3);
await page.evaluate(() => { window.w39.limit = '2'; });
await click('주문 목록 새로고침');
await listed();
assert.equal((await items()).length, 2);
await click('이전 주문 더 보기');
await listed();
observations.list = await items();
assert.equal(new Set(observations.list).size, 3);
has(observations.list[0], '고춧가루', '21,000원', '2026. 10. 6.');
await click('고춧가루');
await opened(m.orders.shipped);
assert.equal(await page.evaluate(() => document.activeElement.innerText), '주문 상세');
await page.screenshot({ path: `${evidence}/list.png` });
await page.evaluate(() => { window.w39.mode = 'lost'; });
await click('주문 목록 새로고침');
await listed();
has(await text(), '서버에 연결할 수 없습니다. 다시 시도해 주세요');
await page.evaluate(() => { window.w39.mode = ''; window.w39.limit = ''; });
await click('주문 목록 새로고침');
await listed();
assert.equal((await items()).length, 3);
passes.push('a first-time visitor finds paid orders in a paged list and opens one without its number');

// 2. 기한 만료와 결제대기(발송 묶음 둘), 결제 뒤 다시 조회
has(await look(m.orders.expired, 'expired'), '기한 만료', '결제 기한이 지나 주문이 끝났습니다');
assert.equal(observations.expired.includes('배송 진행'), false);
let pending = await order(m.orders.pending);
assert.equal(pending.shipments.length, 2);
let seen = await look(m.orders.pending, 'pending');
has(seen, '결제대기', '결제 기한', '결제 확인 후 출고 정보가 표시됩니다', '발송 묶음 2', '어울몰 발송', '판매자 직접 발송', `${pending.payableWon.toLocaleString('ko-KR')}원`,
  ...pending.shipments.map(({ payableWon }) => `${payableWon.toLocaleString('ko-KR')}원`));
await call('customer', `/customer/checkout/orders/${m.orders.pending}/payment-attempts`, { testOutcome: 'approve' });
seen = await look(m.orders.pending, 'paid');
has(seen, '결제 확인 완료', '결제 확인 시각', '출고 준비');
assert.doesNotMatch(seen, /결제 기한|만료/);
pending = await order(m.orders.pending);
assert.deepEqual(pending.shipments.map(({ fulfillment }) => fulfillment.status), ['READY', 'READY']);
for (const { fulfillment } of pending.shipments) has(seen, `잠정 예상일 ${fulfillment.expectedShipDate}`);
passes.push('expired, unpaid and just-paid orders show the server amounts and ship dates after looking up again');

// 3. 부분 환불 뒤 남은 수량으로 출고, 다른 묶음은 지연
const direct = pending.shipments.find(({ shippingMode }) => shippingMode === 'seller_direct');
const joint = pending.shipments.find(({ shippingMode }) => shippingMode === 'owool_fulfillment');
await refund(m.orders.pending, direct.id, m.optionA, 1);
const later = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
await move('sellerA', direct.id, { targetStatus: 'PACKING' });
await move('owool', joint.id, { targetStatus: 'DELAYED', expectedShipDate: later, reason: '가상 산지 사정',
  customerMessage: '<b>하루</b> 늦게 보냅니다' });
seen = await look(m.orders.pending, 'packing-and-delayed');
has(seen, '포장 중', '출고 지연', '환불 1개, 남은 수량 1개', `잠정 예상일 ${later}`, '지연 사유: 가상 산지 사정', '고객 안내: <b>하루</b> 늦게 보냅니다');
await move('sellerA', direct.id, { targetStatus: 'SHIPPED', carrierCode: 'cj_logistics', trackingNumber: '1234-5678-9012' });
seen = await look(m.orders.pending, 'one-shipped');
has(seen, '출고 완료', '출고일 ', '출고 처리', '택배사: CJ대한통운', '운송장: 123456789012', `잠정 예상일 ${later}`);
const links = () => page.evaluate((selector) => [...document.querySelectorAll(`${selector} .fulfillment-tracking-link`)]
  .map(({ href, target, rel }) => ({ href, target, rel })), section);
assert.deepEqual(await links(), [{ href: 'https://www.cjlogistics.com/ko/tool/parcel/tracking',
  target: '_blank', rel: 'noopener noreferrer' }]);
passes.push('each bundle of one order shows its own packing, delay and shipment details');

// 4. 지연 주문을 기타 택배로 출고: 조회 링크를 만들지 않는다
has(await look(m.orders.delayed, 'delayed'), '잠정 예상일 2026-10-10', '지연 사유: 가상 산지 출고 일정 조정');
const delayedShipment = (await order(m.orders.delayed)).shipments[0].id;
await move('sellerB', delayedShipment, { targetStatus: 'PACKING' });
await move('sellerB', delayedShipment, { targetStatus: 'SHIPPED', carrierCode: 'other', carrierName: '가상 화물', trackingNumber: 'FREIGHT1' });
seen = await look(m.orders.delayed, 'other-carrier');
has(seen, '택배사: 가상 화물', '운송장: FREIGHT1');
assert.equal(seen.includes('지연 사유'), false);
assert.deepEqual(await links(), []);
passes.push('a delayed order ships by another carrier without a tracking link or the old delay reason');

// 5. 관리자 정정과 출고 전 전량 취소
const shippedShipment = (await order(m.orders.shipped)).shipments[0].id;
const { version } = await call('admin', `/fulfillment/admin/shipments/${shippedShipment}`);
has(await look(m.orders.shipped, 'shipped'), '택배사: 한진택배', '운송장: QAA0150039');
await call('admin', `/fulfillment/admin/shipments/${shippedShipment}/corrections`, { expectedVersion: version,
  corrected: { trackingNumber: 'FIXED0039' }, reason: '내부 오기 확인', customerMessage: '운송장 번호를 바로잡았습니다' });
seen = await look(m.orders.shipped, 'corrected');
has(seen, '배송 정보 정정', '운송장: FIXED0039', '고객 안내: 운송장 번호를 바로잡았습니다');
assert.equal(seen.includes('운송장: QAA0150039'), false);
assert.equal(seen.includes('내부 오기 확인'), false);
const readyShipment = (await order(m.orders.ready)).shipments[0].id;
await refund(m.orders.ready, readyShipment, m.optionA, 1);
has(await look(m.orders.ready, 'cancelled'), '전체 취소', '취소됨', '취소 처리');
assert.equal(observations.cancelled.split('배송 안내 이력')[0].includes('예상일'), false);
assert.equal((await order(m.orders.ready)).shipments[0].fulfillment.status, 'CANCELLED');
passes.push('a corrected tracking number replaces the old one without internal reasons; a cancelled order is found');

// 6. 느린 이전 조회가 나중 조회를 덮지 않는다
await page.evaluate((id) => { window.w39.slow = id; }, m.orders.shipped);
await submit(m.orders.shipped);
await look(m.orders.delayed);
await new Promise((done) => { setTimeout(done, 2500); });
has(await text(), 'FREIGHT1');
assert.equal((await text()).includes('FIXED0039'), false);
await page.evaluate(() => { window.w39.slow = ''; });
passes.push('a slow earlier lookup never replaces the later order');

// 7. 오류 뒤 이전 주문이 남지 않고 다시 조회할 수 있다
await page.evaluate(() => { window.w39.mode = '503'; });
await failure(m.orders.shipped, 'serverError');
await page.evaluate(() => { window.w39.mode = 'lost'; });
await failure(m.orders.shipped, 'connectionLost');
await page.evaluate(() => { window.w39.mode = ''; });
await look(` ${m.orders.shipped} `);
await failure(randomUUID(), 'unknownOrder');
await failure('주문번호아님', 'malformedOrder');
assert.match(observations.malformedOrder, /주문 번호 형식/);
assert.match(observations.serverError, /잠시 후 다시/);
assert.match(observations.connectionLost, /서버에 연결할 수 없습니다/);
passes.push('failures clear the previous order and the same order can be looked up again');

// 8. 재방문, 로그인 만료, 다른 고객
await look(m.orders.shipped);
await open();
await opened(m.orders.shipped);
assert.ok((await text()).includes(`주문 번호 ${m.orders.shipped}`));
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: false });
observations.narrow = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
await page.evaluate((selector) => document.querySelector(`${selector} h3`).scrollIntoView(), section);
await page.screenshot({ path: `${evidence}/narrow.png` });
await page.cdp('Emulation.clearDeviceMetricsOverride', {});
assert.ok(observations.narrow[0] <= observations.narrow[1], 'no sideways scroll at 430px');
passes.push('a revisit opens the last order by itself and fits a 430px screen');
await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
await failure(m.orders.shipped, 'signedOut');
assert.match(observations.signedOut, /다시 로그인/);
await login('fresh');
await open();
assert.deepEqual(await page.evaluate((selector) => [document.querySelector('#pending-order-id').value,
  sessionStorage.getItem('owool-checkout-order-id'), document.querySelectorAll(`${selector} [role="alert"]`).length], section), ['', null, 0]);
has(await text(), '결제를 마친 주문이 없습니다');
passes.push("another customer in the same tab never sees the previous customer's order number");
await failure(m.orders.shipped, 'otherCustomer');
assert.equal(observations.otherCustomer, '본인 주문을 찾을 수 없습니다');
const status = async (who) => (await fetch(`${api}/customer/checkout/orders/${m.orders.shipped}`,
  { headers: who ? { cookie: cookies[who] } : {} })).status;
assert.deepEqual([await status(), await status('sellerA'), await status('admin')], [401, 403, 403]);
passes.push('signed-out visitors, sellers, admins and other customers cannot read the order');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W39', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W39_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
