// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w31fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.admin, 'qa+a0150031-fulfillment-admin@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W31 monitoring check', { profileId });
const page = task.page('p1');
const form = 'form[aria-label="관제 조회 조건"]';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
const oldDay = '2026-10-06';
const [farmA, farmB, owool] = m.sellerIds;

async function session(name, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[name], password: c.password, role }) });
  assert.ok(response.ok, `${name} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
async function call(cookie, method, path, body) {
  const response = await fetch(api + path, { method, headers: { origin: web, cookie,
    'content-type': 'application/json', 'idempotency-key': randomUUID() },
  body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await response.text();
  assert.ok(response.ok, `${method} ${path} ${response.status} ${value.slice(0, 200)}`);
  return value ? JSON.parse(value) : null;
}
const shot = (name) => page.screenshot({ path: `${evidence}/${name}.png` });
const visible = (needle, timeout = 30000) => page.waitForFunction(
  (value) => document.body.innerText.includes(value), needle, { timeout });
const summary = () => page.evaluate(() =>
  document.querySelector('[aria-label="관제 요약"]')?.innerText.replace(/\s+/g, ' ') ?? '');
const lists = () => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('.catalog-admin-grid > section')].map((section) => [
    section.querySelector('h2').firstChild.textContent.trim(),
    { shown: section.querySelector('h2 small').innerText,
      items: [...section.querySelectorAll('li')].map((item) => ({ text: item.innerText,
        id: item.querySelector('small').innerText.replace('근거 ', ''),
        href: item.querySelector('a')?.getAttribute('href') ?? null })) }])));
const ids = (list) => list.items.map(({ id }) => id).sort();
const settled = () => page.waitForFunction(() => !document.body.innerText.includes('조회 중입니다.') &&
  (document.querySelector('[aria-label="관제 요약"]') || document.querySelector('main [role=alert]')),
undefined, { timeout: 60000 });
async function login() {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
    `${api}/auth/logout`);
  await page.reload({ timeout: 60000 });
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', 'admin');
  await page.fill('#login-email', c.admin);
  await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit());
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
async function open() {
  await page.goto(`${web}/account/admin/monitoring`, { timeout: 60000 });
  await settled();
}
async function query(value) {
  for (const name of ['from', 'to']) if (value[name]) await page.fill(`${form} input[name=${name}]`, value[name]);
  for (const name of ['sellerId', 'orderStatus', 'claimStatus'])
    if (value[name] !== undefined) await page.selectOption(`${form} select[name=${name}]`, value[name]);
  await page.evaluate((selector) => document.querySelector(selector).requestSubmit(), form);
  await new Promise((done) => setTimeout(done, 150));
  await settled();
}
async function refresh() {
  await page.evaluate((selector) => [...document.querySelectorAll(`${selector} button`)]
    .find(({ innerText }) => innerText === '새로고침').click(), form);
  await new Promise((done) => setTimeout(done, 150));
  await settled();
}

const customer = await session('customer', 'customer');
const sellerA = await session('sellerA', 'seller');
const sellerB = await session('sellerB', 'seller');
const owoolCookie = await session('owool', 'seller');
const admin = await session('admin', 'admin');
for (const cookie of [customer, sellerA])
  assert.equal((await fetch(`${api}/admin/monitoring?from=${today}&to=${today}`, { headers: { cookie } })).status, 403);

// 준비: 두 판매자 통합 주문의 결제 거절과 처리할 일들을 실제 고객·판매자 요청으로 만든다
for (const optionId of m.optionIds.slice(0, 2))
  await call(customer, 'PUT', `/customer/cart/items/${optionId}`, { quantity: 1 });
const reservation = await call(customer, 'POST', '/customer/checkout/reservations');
const { quote } = await call(customer, 'GET', `/customer/checkout/reservations/${reservation.id}`);
const order = await call(customer, 'POST', '/customer/checkout/orders', { reservationId: reservation.id,
  addressId: m.addressId, expectedPayableWon: quote.totalWon, selections: {} });
const declined = await call(customer, 'POST', `/customer/checkout/orders/${order.id}/payment-attempts`, { testOutcome: 'decline' });
await call(owoolCookie, 'POST', `/catalog/seller/options/${m.optionIds[2]}/stock`, { quantity: 0 });
await call(sellerB, 'POST', `/catalog/seller/options/${m.optionIds[1]}/stock`, { quantity: 40 });
await call(sellerA, 'POST', `/catalog/seller/products/${m.productIds[0]}/sale-stop-requests`, { reason: 'W31 판매중지 요청' });
await call(sellerA, 'POST', '/shipping/seller/requests', { policy: { feeWon: 3500, freeThresholdWon: 60000,
  cutoffTime: null, blockedPostalRanges: [] } });
const question = await call(customer, 'POST', '/customer/support/questions', { productId: m.productIds[0], text: 'W31 문의' });
const claim = await call(customer, 'POST', '/customer/support/claims', { orderId: m.orderIds[2],
  shipmentOrderId: m.shipmentIds[2], optionId: m.optionIds[2], kind: 'RETURN', reasonCode: 'damaged',
  reason: 'W31 클레임', quantity: 1 });
const pending = {
  stock: (await call(admin, 'GET', '/catalog/admin/stock-requests'))[0].requestId,
  stop: (await call(admin, 'GET', '/catalog/admin/sale-stop-requests'))[0].id,
  shipping: (await call(admin, 'GET', '/shipping/admin/requests'))[0].id,
};
const total = quote.totalWon.toLocaleString('ko-KR');

// 1. 오늘 기본 조회: 여섯 목록과 요약이 만든 자료와 일치한다
await login();
await open();
let view = await lists();
let line = await summary();
await shot('today-all-lists');
assert.deepEqual(ids(view['승인 대기']), [m.proposal, pending.stock, pending.stop, pending.shipping].sort());
assert.deepEqual(ids(view['실패 결제 시도']), [declined.id]);
assert.match(view['실패 결제 시도'].items[0].text, new RegExp(`DECLINED.*${order.id}.*${total}원.*PENDING_PAYMENT`));
assert.deepEqual(ids(view['미출고']), []);
assert.deepEqual(ids(view['재고 이상']), [m.optionIds[2]]);
assert.deepEqual(ids(view['클레임']), [claim.id]);
assert.equal(view['미처리 문의'].items[0].id, question.id);
assert.equal(view['미처리 문의'].shown, '50건 표시');
assert.match(line, /주문 생성 1건 · 상품매출 0원/);
assert.match(line, /재고 이상 1개/);
assert.match(line, /클레임 접수 1건 · 승인 대기 4건 · 미처리 문의 51건/);
observations.approvalText = view['승인 대기'].items.map(({ text }) => text);
passes.push('today view shows all six exception lists and totals, with 51 questions listed as 50');

// 2. 기간·판매자·주문 상태·클레임 상태 조건
await query({ from: oldDay, to: oldDay });
line = await summary(); view = await lists();
assert.match(line, /주문 생성 3건 · 상품매출 57,000원/);
assert.match(line, /클레임 접수 0건 · 승인 대기 4건/);
assert.deepEqual(ids(view['미출고']), m.shipmentIds.slice(0, 2).sort());
assert.deepEqual(ids(view['실패 결제 시도']), []);
await query({ orderStatus: 'EXPIRED' });
line = await summary(); view = await lists();
assert.match(line, /주문 생성 0건 · 상품매출 0원/);
assert.deepEqual(ids(view['미출고']), []);
await query({ from: today, to: today, orderStatus: 'PENDING_PAYMENT' });
assert.match(await summary(), /주문 생성 1건/);
assert.equal((await lists())['실패 결제 시도'].items.length, 1);
await query({ orderStatus: 'PAID' });
assert.match(await summary(), /주문 생성 0건/);
assert.equal((await lists())['실패 결제 시도'].items.length, 0);
await query({ orderStatus: '', claimStatus: 'REJECTED' });
assert.match(await summary(), /클레임 접수 0건/);
assert.deepEqual(ids((await lists())['클레임']), []);
await query({ claimStatus: 'REQUESTED' });
assert.match(await summary(), /클레임 접수 1건/);
assert.deepEqual(ids((await lists())['클레임']), [claim.id]);
await query({ claimStatus: '', sellerId: farmB });
line = await summary(); view = await lists();
assert.match(line, /주문 생성 1건/);
assert.match(line, /재고 이상 0개 클레임 접수 0건 · 승인 대기 1건 · 미처리 문의 50건/);
assert.deepEqual(ids(view['승인 대기']), [pending.stock]);
assert.match(view['실패 결제 시도'].items[0].text, new RegExp(`통합 결제 요청액 ${total}원`));
await query({ sellerId: owool });
line = await summary(); view = await lists();
assert.match(line, /주문 생성 0건/);
assert.deepEqual([ids(view['재고 이상']), ids(view['클레임']), ids(view['실패 결제 시도'])], [[m.optionIds[2]], [claim.id], []]);
passes.push('period, seller, order status and claim status filters each change the right numbers and lists');

// 3. 목록에서 처리할 원자료로 이동
await query({ sellerId: '' });
view = await lists();
const targets = { proposal: `proposal-${m.proposal}`, stock: `stock-${pending.stock}`,
  stop: `sale-stop-${pending.stop}`, shipping: `shipping-${pending.shipping}` };
observations.approvalLinks = {};
for (const [name, target] of Object.entries(targets)) {
  await open();
  const href = view['승인 대기'].items.find(({ id }) => target.endsWith(id)).href;
  await page.click(`a[href="${href}"]`);
  await page.waitForFunction((id) => document.getElementById(id), target, { timeout: 60000 });
  await new Promise((done) => setTimeout(done, 1500));
  observations.approvalLinks[name] = await page.evaluate((id) => {
    const box = document.getElementById(id).getBoundingClientRect();
    return { path: location.pathname, top: Math.round(box.top), windowHeight: innerHeight,
      inView: box.top >= 0 && box.top < innerHeight, scrollY: Math.round(scrollY),
      focused: document.activeElement?.id === id };
  }, target);
  assert.ok(observations.approvalLinks[name].inView && observations.approvalLinks[name].focused, name);
}
await shot('approval-link-landing');
for (const [name, id, needle] of [['미처리 문의', question.id, 'W31 문의'], ['클레임', claim.id, 'W31 클레임']]) {
  await open();
  await page.click(`a[href="${view[name].items[0].href}"]`);
  await page.waitForFunction((value) => location.search.includes(value), id, { timeout: 60000 });
  await visible(needle, 60000);
}
await open();
await page.click(`a[href="${view['재고 이상'].items[0].href}"]`);
await visible('고춧가루', 60000);
observations.stockPage = await page.evaluate(() => ({ path: location.pathname, soldOut: document.body.innerText.includes('품절') }));
passes.push('question, claim, stock and approval items open their own source, scrolled to the exact approval item');

// 4. 처리 후 새로고침: 끝난 일은 사라지고 상태가 바뀐다
await open();
await call(customer, 'POST', `/customer/checkout/orders/${order.id}/payment-attempts`, { testOutcome: 'approve' });
await refresh();
line = await summary(); view = await lists();
assert.match(line, /주문 생성 1건 · 상품매출 39,000원/);
assert.match(view['실패 결제 시도'].items[0].text, /결제완료\(이전 실패 이력\)/);
assert.equal(view['미출고'].items.length, 2);
const shipmentA = view['미출고'].items.find(({ text }) => text.includes('seller-a')).id;
const packing = await call(sellerA, 'POST', `/fulfillment/seller/shipments/${shipmentA}/transitions`,
  { targetStatus: 'PACKING', expectedVersion: (await call(sellerA, 'GET', `/fulfillment/seller/shipments/${shipmentA}`)).version });
await refresh();
assert.match((await lists())['미출고'].items.find(({ id }) => id === shipmentA).text, /PACKING/);
await call(sellerA, 'POST', `/fulfillment/seller/shipments/${shipmentA}/transitions`,
  { targetStatus: 'SHIPPED', expectedVersion: packing.version, carrierCode: 'hanjin', trackingNumber: 'W31TEST001' });
await call(sellerA, 'POST', `/seller/support/questions/${question.id}/replies`, { text: 'W31 답변' });
await refresh();
view = await lists();
assert.equal(view['미출고'].items.length, 1);
assert.match(await summary(), /미처리 문의 51건/);
const detail = await call(admin, 'GET', `/admin/support/questions/${question.id}`);
await call(admin, 'POST', `/admin/support/questions/${question.id}/publish`, { messageId: detail.messages[0].id });
await call(admin, 'POST', `/admin/support/claims/${claim.id}/decision`, { decision: 'reject', reason: 'W31 반려', version: 1 });
await call(admin, 'POST', `/catalog/admin/stock-requests/${pending.stock}/approve`);
await call(admin, 'POST', `/catalog/admin/sale-stop-requests/${pending.stop}/reject`, { reason: 'W31 반려' });
await call(admin, 'POST', `/shipping/admin/requests/${pending.shipping}/reject`, { reason: 'W31 반려' });
await call(admin, 'POST', `/catalog/admin/proposals/${m.proposal}/reject`, { reason: 'W31 반려' });
await call(owoolCookie, 'POST', `/catalog/seller/options/${m.optionIds[2]}/stock`, { quantity: 5 });
await refresh();
view = await lists();
assert.equal(view['재고 이상'].items.length, 1);
assert.equal(view['승인 대기'].items.length, 1);
await call(admin, 'POST', `/catalog/admin/stock-requests/${view['승인 대기'].items[0].id}/approve`);
await refresh();
line = await summary(); view = await lists();
await shot('after-processing');
assert.match(line, /재고 이상 0개 클레임 접수 1건 · 승인 대기 0건 · 미처리 문의 50건/);
assert.deepEqual([view['승인 대기'], view['재고 이상'], view['클레임']].map(({ items }) => items.length), [0, 0, 0]);
assert.equal(view['미처리 문의'].items.some(({ id }) => id === question.id), false);
passes.push('after payment, shipping, publishing and approvals a refresh removes finished work and updates totals');

// 5. 잘못된 기간과 조회 실패: 이전 숫자를 남기지 않고 다시 조회하면 회복한다
await query({ from: today, to: oldDay });
observations.reversedPeriod = await page.evaluate(() => document.querySelector('main [role=alert]')?.innerText);
assert.match(observations.reversedPeriod, /400/);
assert.equal(await summary(), '');
await query({ from: oldDay, to: oldDay });
assert.match(await summary(), /57,000원/);
await page.evaluate(() => { window.w31Fetch = window.fetch; window.fetch = async (url, init) =>
  String(url).includes('/admin/monitoring') ? new Response('{}', { status: 503 }) : window.w31Fetch(url, init); });
await refresh();
assert.match(await page.evaluate(() => document.querySelector('main [role=alert]').innerText), /503/);
assert.equal(await summary(), '');
await page.evaluate(() => { window.fetch = window.w31Fetch; });
await refresh();
assert.match(await summary(), /57,000원/);
assert.equal(await page.evaluate(() => Boolean(document.querySelector('main [role=alert]'))), false);
passes.push('an invalid period or failed request hides old numbers and recovers on the next query');

// 6. 조건을 바꾸고 조회 대신 새로고침해도 화면에 보이는 조건으로 조회하고, 적용 조건을 표시한다
await page.selectOption(`${form} select[name=sellerId]`, farmA);
await refresh();
observations.changedWithoutQuery = { formSeller: await page.evaluate((selector) =>
  document.querySelector(`${selector} select[name=sellerId]`).selectedOptions[0].innerText, form),
summary: (await summary()).slice(0, 150) };
await shot('changed-without-query');
assert.match(await summary(), /적용 조건: 2026-10-06 ~ 2026-10-06 · 판매자 qa-a0150031-fulfillment-seller-a · 주문 상태 전체 · 클레임 상태 전체 주문 생성 1건 · 상품매출 23,000원/);
await page.selectOption(`${form} select[name=sellerId]`, farmB);
assert.match(await summary(), /적용 조건: .* · 판매자 qa-a0150031-fulfillment-seller-a ·/);
passes.push('refresh uses the visible conditions and results always name the conditions they came from');

// 7. 판매자 선택지만 실패하면 관제 숫자는 유지되고, 로그아웃 뒤에는 자료를 숨긴다
const { identifier } = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source:
  `window.w31Fetch=window.fetch;window.fetch=(url,init)=>String(url).endsWith('/catalog/sellers')?Promise.resolve(new Response('',{status:503})):window.w31Fetch(url,init);` });
await open();
await visible('판매자 선택지를 불러오지 못했습니다. 새로고침해 주세요.');
assert.match(await summary(), /주문 생성 1건/);
await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
await page.evaluate(() => { window.fetch = window.w31Fetch; });
await refresh();
await page.waitForFunction((selector) => document.querySelectorAll(`${selector} select[name=sellerId] option`).length === 4, form);
assert.equal((await page.evaluate(() => document.body.innerText)).includes('선택지를 불러오지 못했습니다'), false);
await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
await refresh();
await visible('관리자 로그인이 필요합니다.');
assert.equal(await summary(), '');
passes.push('a failed seller list keeps the numbers and recovers; a signed-out refresh hides everything');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W31', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W31_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
