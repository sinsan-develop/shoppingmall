// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w45fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150045-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const seen = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W45 history check', { profileId });
const page = task.page('p1');
const box = 'section[aria-labelledby="paid-order-history-heading"]';
const card = 'section[aria-labelledby="customer-refund-heading"]';
const expected = m.expected.map(({ id }) => id);

const call = async (path, { cookie, method = 'GET', body } = {}) => {
  const response = await fetch(`${api}${path}`, { method, headers: { connection: 'close', ...(cookie ? { cookie } : {}),
    ...(method === 'GET' ? {} : { origin: web, 'content-type': 'application/json', 'idempotency-key': randomUUID() }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text };
};
const ok = async (...args) => {
  const result = await call(...args);
  assert.ok(result.status < 300, `${args[0]} ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
};
async function session(name, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web, connection: 'close' },
    body: JSON.stringify({ email: c[name], password: c.password, role }) });
  assert.ok(response.ok, `${name} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const [customer, fresh, seller] = await Promise.all([session('customer', 'customer'),
  session('fresh', 'customer'), session('seller', 'seller')]);

const logout = async () => {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
};
async function login(name, role) {
  await logout();
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((entry) => entry.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', role);
  await page.fill('#login-email', c[name]);
  await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit());
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
const text = (selector) => page.evaluate((value) => document.querySelector(value)?.innerText ?? '', selector);
const list = () => page.evaluate((value) => [...document.querySelectorAll(`${value} li button`)].map((entry) => ({
  id: /주문 ([0-9a-f-]{36})/.exec(entry.innerText)?.[1], pressed: entry.getAttribute('aria-pressed') === 'true',
  text: entry.innerText })), box);
const status = () => page.evaluate((value) => document.querySelector(`${value} [role=alert]`)?.innerText ?? '', box);
const inView = () => page.evaluate((value) => {
  const { top, bottom } = document.querySelector(`${value} [role=alert]`).getBoundingClientRect();
  return top >= 0 && bottom <= innerHeight;
}, box);
const focused = () => page.evaluate(() => document.activeElement?.innerText ?? '');
const labels = () => page.evaluate((value) => [...document.querySelectorAll(`${value} > button`)].map((entry) => entry.innerText.trim()), box);
const settled = () => page.waitForFunction((value) => {
  const button = document.querySelector(`${value} > button`);
  return button && button.getAttribute('aria-disabled') !== 'true';
}, box, { timeout: 30000 });
const press = async (label) => {
  await settled();
  await page.evaluate(([value, wanted]) => {
    const button = [...document.querySelectorAll(`${value} > button`)].find((entry) => entry.innerText.trim() === wanted);
    button.scrollIntoView({ block: 'center' }); button.focus(); button.click();
  }, [box, label]);
  await page.waitForTimeout(150);
  await settled();
};
const choose = async (id) => {
  await settled();
  await page.evaluate(([value, wanted]) => {
    const button = [...document.querySelectorAll(`${value} li button`)].find((entry) => entry.innerText.includes(wanted));
    button.scrollIntoView({ block: 'center' }); button.focus(); button.click();
  }, [box, id]);
  await page.waitForTimeout(150);
  await settled();
};
// 다음 요청만 골라 실패·지연시킨다
const arm = () => page.evaluate(() => {
  const real = window.fetch; window.w45 = { list: '', detail: '' };
  window.fetch = async (url, init) => {
    const target = String(url);
    const mode = target.includes('/orders?') ? window.w45.list :
      /\/orders\/[0-9a-f-]{36}$/.test(target) ? window.w45.detail : '';
    if (mode === 'lost') throw new TypeError('Failed to fetch');
    if (/^\d+$/.test(mode)) return new Response('{}', { status: Number(mode) });
    return real(url, init);
  };
});
const fault = (kind, mode) => page.evaluate(([name, value]) => { window.w45[name] = value; }, [kind, mode]);
const shot = async (name, selector = box, block = 'start') => {
  await page.evaluate(([value, at]) => document.querySelector(value).scrollIntoView({ block: at }), [selector, block]);
  await page.screenshot({ path: `${evidence}/${name}.png` });
};
async function openCart(ready = true) {
  await page.goto(`${web}/cart`, { timeout: 60000 });
  await page.waitForFunction((value) => document.querySelector(value), box, { timeout: 60000 });
  if (ready) await settled();
  await arm();
}

// 준비: 결제하지 않은 주문 1건, 6번째 주문에는 환불 요청 1건
await ok(`/customer/cart/items/${m.option}`, { cookie: customer, method: 'PUT', body: { quantity: 1 } });
const hold = await ok('/customer/checkout/reservations', { cookie: customer, method: 'POST' });
const { quote } = await ok('/customer/checkout/reservations/active', { cookie: customer });
const pending = await ok('/customer/checkout/orders', { cookie: customer, method: 'POST', body: { reservationId: hold.id,
  addressId: m.addressId, selections: {}, expectedPayableWon: quote.totalWon } });
const detail = await ok(`/customer/checkout/orders/${expected[5]}`, { cookie: customer });
const [part] = detail.shipments;
await ok(`/customer/checkout/orders/${expected[5]}/refund-cases`, { cookie: customer, method: 'POST', body: {
  shipmentOrderId: part.id, lines: [{ optionId: part.lines[0].optionId, quantity: 1 }], reasonCode: 'customer_request', reason: 'W45 여섯째 주문' } });

// 1. 첫 쪽: 최근 20건, 결제 안 한 주문은 없고 내용이 맞다
await login('customer', 'customer');
await openCart();
let rows = await list();
assert.deepEqual(rows.map(({ id }) => id), expected.slice(0, 20));
assert.ok(!rows.some(({ id }) => id === pending.id));
seen.first = rows[0].text;
assert.match(rows[0].text, /W45 주문상품 01 · 기본 외 2개 품목/);
for (const [index, row] of rows.entries()) assert.ok(row.text.includes(`${m.expected[index].won.toLocaleString('ko-KR')}원`), row.text);
assert.ok(rows.every(({ pressed }) => !pressed));
assert.equal(await text(card), '');
assert.deepEqual(await labels(), ['주문 목록 새로고침', '이전 주문 더 보기']);
await shot('first');
passes.push('first-page');

// 2. 더 보기 실패는 보던 목록을 지우지 않고, 같은 버튼으로 이어진다
seen.more = {};
for (const mode of ['503', 'lost', '401']) {
  await fault('list', mode);
  await press('이전 주문 더 보기');
  seen.more[mode] = await status();
  assert.ok(await inView(), 'the message is visible next to the pressed button');
  assert.equal(await focused(), '이전 주문 더 보기');
  assert.equal((await list()).length, 20);
}
await shot('more-failure', `${box} [role=alert]`, 'center');
await fault('list', '');
assert.deepEqual(seen.more, { 503: '이전 주문을 불러오지 못했습니다. 다시 조회해 주세요',
  lost: '연결이 끊겨 이전 주문을 불러오지 못했습니다. 다시 조회해 주세요', 401: '로그아웃한 뒤 구매자 역할로 다시 로그인해 주세요' });
passes.push('more-failure');

// 3. 끝까지 넘기기: 같은 시각 주문이 쪽 경계에 걸려도 빠짐·중복이 없다
await press('이전 주문 더 보기');
assert.deepEqual((await list()).map(({ id }) => id), expected.slice(0, 40));
assert.equal(await status(), '');
assert.ok((await focused()).includes(expected[20]), 'focus moves to the first new order');
await press('이전 주문 더 보기');
assert.ok((await focused()).includes(expected[40]));
assert.deepEqual((await list()).map(({ id }) => id), expected);
assert.deepEqual(await labels(), ['주문 목록 새로고침']);
await shot('last', box, 'end');
passes.push('paging');

// 4. 마지막 쪽 주문을 고르면 그 주문의 환불 화면이 열린다
const last = expected.at(-1);
await choose(last);
await page.waitForFunction((value) => document.querySelector(value), card, { timeout: 30000 });
const lastDetail = await ok(`/customer/checkout/orders/${last}`, { cookie: customer });
seen.card = await text(card);
assert.ok(seen.card.includes(lastDetail.shipments[0].id));
assert.ok(seen.card.includes('접수된 환불 요청이 없습니다'));
assert.deepEqual((await list()).filter(({ pressed }) => pressed).map(({ id }) => id), [last]);
assert.equal(await page.evaluate(() => document.activeElement?.id), 'customer-refund-heading');
await shot('selected', card);
// 다른 주문으로 바꾸면 이력도 바뀌고, 돌아오면 섞이지 않는다
await choose(expected[5]);
await page.waitForFunction((value) => document.querySelector(value)?.innerText.includes('W45 여섯째 주문'), card, { timeout: 30000 });
assert.ok((await text(card)).includes(part.id));
await choose(expected[0]);
await page.waitForFunction((value) => document.querySelector(value)?.innerText.includes('접수된 환불 요청이 없습니다'), card, { timeout: 30000 });
assert.ok(!(await text(card)).includes('W45 여섯째 주문'));
assert.equal(await page.evaluate((value) => document.querySelectorAll(`${value} form`).length, card), 2);
assert.equal((await list()).length, 45);
passes.push('select');

// 5. 선택 실패는 기존 선택을 유지하고 알린다
seen.select = {};
for (const mode of ['503', '404', 'lost', '401']) {
  await fault('detail', mode);
  await choose(expected[42]);
  seen.select[mode] = await status();
  assert.ok(await inView());
  assert.ok((await focused()).includes(expected[42]), 'a failed choice keeps the keyboard position');
  assert.deepEqual((await list()).filter(({ pressed }) => pressed).map(({ id }) => id), [expected[0]]);
}
assert.deepEqual(seen.select, { 503: '주문을 열지 못했습니다. 잠시 뒤 다시 선택해 주세요', 404: '본인 주문을 다시 확인해 주세요',
  lost: '연결이 끊겨 주문을 열지 못했습니다. 다시 선택해 주세요', 401: '로그아웃한 뒤 구매자 역할로 다시 로그인해 주세요' });
await shot('select-failure', `${box} [role=alert]`, 'center');
await fault('detail', '');
passes.push('select-failure');

// 6. 보는 사이 새 결제가 완료되면: 새로고침에서 맨 위에 나타나고 고른 주문은 그대로다
await openCart();
await choose(expected[1]);
await ok(`/customer/checkout/orders/${pending.id}/payment-attempts`, { cookie: customer, method: 'POST', body: { testOutcome: 'approve' } });
await press('이전 주문 더 보기');
assert.deepEqual((await list()).map(({ id }) => id), expected.slice(0, 40), 'paging stays stable while a new order arrives');
await fault('list', 'lost');
await press('주문 목록 새로고침');
seen.refreshLost = await status();
assert.match(seen.refreshLost, /^연결이 끊겨/);
assert.ok(await inView());
assert.equal(await focused(), '주문 목록 새로고침');
assert.equal((await list()).length, 40);
await fault('list', '');
await press('주문 목록 새로고침');
rows = await list();
assert.deepEqual(rows.map(({ id }) => id), [pending.id, ...expected.slice(0, 19)]);
assert.deepEqual(rows.filter(({ pressed }) => pressed).map(({ id }) => id), [expected[1]]);
assert.equal(await status(), '');
passes.push('refresh');

// 7. 키보드만으로 더 보기와 선택
await page.evaluate((value) => [...document.querySelectorAll(`${value} > button`)].at(-1).focus(), box);
await page.keyboard.press('Enter');
await page.waitForFunction((value) => document.querySelectorAll(`${value} li`).length === 40, box, { timeout: 30000 });
await settled();
assert.ok((await focused()).includes(expected[19]), 'Enter on more continues from the first new order');
for (let step = 0; step < 5; step += 1) await page.keyboard.press('Tab');
assert.ok((await focused()).includes(expected[24]));
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.activeElement?.id === 'customer-refund-heading', undefined, { timeout: 30000 });
assert.equal((await list())[25].pressed, true);
passes.push('keyboard');

// 8. 좁은 화면
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: false });
seen.narrow = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
assert.ok(seen.narrow[0] <= seen.narrow[1]);
await shot('narrow');
await page.cdp('Emulation.clearDeviceMetricsOverride');
passes.push('narrow');

// 9. 권한: 비로그인·판매자·빈 고객, 타인 주문
const path = '/customer/checkout/orders?status=PAID&limit=20';
assert.deepEqual([(await call(path)).status, (await call(path, { cookie: seller })).status,
  (await call(`/customer/checkout/orders/${expected[0]}`, { cookie: fresh })).status,
  (await call(`${path}&cursor=broken`, { cookie: customer })).status], [401, 403, 404, 400]);
const foreign = await ok(path, { cookie: customer });
const probe = await ok(`${path}&cursor=${foreign.nextCursor}`, { cookie: fresh });
assert.deepEqual(probe, { items: [], nextCursor: null });
await login('fresh', 'customer'); await openCart();
seen.empty = await text(box);
assert.ok(seen.empty.includes('결제완료 주문이 없습니다'));
await login('seller', 'seller'); await openCart();
seen.seller = await status();
assert.equal((await list()).length, 0);
await logout(); await openCart();
seen.anonymous = await status();
assert.equal((await list()).length, 0);
await shot('anonymous');
passes.push('access');

await writeFile(`${evidence}/result.json`, JSON.stringify({ systemId: m.systemId, passes, seen }, null, 1));
console.log(`W45_BROWSER_PASS=${passes.length} ${JSON.stringify(seen, null, 1)}`);
