// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w43fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150043-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const seen = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W43 promotion check', { profileId });
const page = task.page('p1');
const panel = 'section[aria-labelledby="promotion-quote-heading"]';
const won = (value) => `${value.toLocaleString('ko-KR')}원`;

const call = async (path, { cookie, method = 'GET', body, origin = web } = {}) => {
  const response = await fetch(`${api}${path}`, { method, headers: { connection: 'close', ...(cookie ? { cookie } : {}),
    ...(method === 'GET' ? {} : { origin, 'content-type': 'application/json', 'idempotency-key': randomUUID() }) },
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
const [customer, fresh, seller, admin] = await Promise.all([session('customer', 'customer'),
  session('fresh', 'customer'), session('seller', 'seller'), session('admin', 'admin')]);

// 운영자 API로 혜택을 만든다
const iso = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
async function campaign(title, kind, amountValue, over = {}) {
  const created = await ok('/promotions/admin/campaigns', { cookie: admin, method: 'POST', body: { title, kind,
    scope: 'all', targetIds: [], startsAt: iso(-10), endsAt: iso(600), minimumEligibleGoodsWon: 0, amountKind: 'fixed',
    amountValue, maxDiscountWon: null, directIssueLimit: 5, totalUseLimit: 5, perAccountUseLimit: 1, code: null, ...over } });
  return created.campaignId ?? created.id;
}
const issue = (id, accountId) => ok(`/promotions/admin/campaigns/${id}/grants`,
  { cookie: admin, method: 'POST', body: { accountId, reason: 'W43 QA' } });
const ids = {};
ids.fixed = await campaign('W43 상품 5천원', 'goods_discount', 5000, { code: 'W43-GOODS' });
ids.percent = await campaign('W43 고추 3.33%', 'goods_discount', 333,
  { amountKind: 'percent', maxDiscountWon: 10000, scope: 'options', targetIds: [m.options.chili], minimumEligibleGoodsWon: 46000 });
ids.large = await campaign('W43 백만원 이상', 'goods_discount', 9000, { minimumEligibleGoodsWon: 1_000_000 });
ids.support = await campaign('W43 배송비 5천원', 'shipping_support', 5000, { perAccountUseLimit: 2 });
await campaign('W43 배송 코드', 'shipping_support', 2000, { code: 'W43-SHIP' });
await campaign('W43 끝난 혜택', 'goods_discount', 1000, { startsAt: iso(-60), endsAt: iso(-5), code: 'W43-ENDED' });
await campaign('W43 시작 전', 'goods_discount', 1000, { startsAt: iso(60), code: 'W43-FUTURE' });
await campaign('W43 A 전용 배송', 'shipping_support', 1000, { scope: 'sellers', targetIds: [m.sellerA], code: 'W43-SELLER' });
await campaign('W43 한 번뿐', 'goods_discount', 1000, { totalUseLimit: 1, code: 'W43-LAST' });
ids.stop = await campaign('W43 곧 중지', 'goods_discount', 7000, { code: 'W43-STOP' });
for (const id of [ids.fixed, ids.percent, ids.large, ids.support]) await issue(id, m.customerId);
await issue(ids.fixed, m.freshId);
// 다른 고객이 마지막 1회를 먼저 쓴다
await ok(`/customer/cart/items/${m.options.chili}`, { cookie: fresh, method: 'PUT', body: { quantity: 1 } });
const other = await ok('/customer/checkout/reservations', { cookie: fresh, method: 'POST' });
await ok('/customer/checkout/orders', { cookie: fresh, method: 'POST', body: { reservationId: other.id,
  addressId: m.freshAddressId, selections: { goodsCoupon: { code: 'W43-LAST' }, shippingCoupons: [] }, expectedPayableWon: 25000 } });
for (const [name, quantity] of [['chili', 2], ['garlic', 4], ['powder', 1]])
  await ok(`/customer/cart/items/${m.options[name]}`, { cookie: customer, method: 'PUT', body: { quantity } });

async function login(name, role) {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', role);
  await page.fill('#login-email', c[name]);
  await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit());
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
const text = (selector = 'main') => page.evaluate((value) => document.querySelector(value)?.innerText ?? '', selector);
const alerts = () => page.evaluate(() => [...document.querySelectorAll('main [role=alert]')].map((entry) => entry.innerText));
const press = async (label) => {
  await page.waitForFunction((value) => [...document.querySelectorAll('main button')]
    .some((entry) => entry.innerText.trim() === value && !entry.disabled), label, { timeout: 30000 });
  await page.evaluate((value) => [...document.querySelectorAll('main button')]
    .find((entry) => entry.innerText.trim() === value).click(), label);
};
const has = (selector, needle) => page.waitForFunction(([value, part]) =>
  document.querySelector(value)?.innerText.includes(part), [selector, needle], { timeout: 30000 });
const arm = () => page.evaluate(() => {
  if (window.w43) return;
  const real = window.fetch; window.w43 = { mode: '', quotes: [] };
  window.fetch = async (url, init) => {
    if (!String(url).endsWith('/promotions/quote')) return real(url, init);
    window.w43.quotes.push(JSON.parse(init.body));
    if (window.w43.mode === '503') return new Response('{}', { status: 503 });
    if (window.w43.mode === '401') return new Response('{}', { status: 401 });
    if (window.w43.mode === 'lost') throw new TypeError('Failed to fetch');
    return real(url, init);
  };
});
const fault = (mode) => page.evaluate((value) => { window.w43.mode = value; }, mode);
const preview = async () => {
  await press('견적 다시 확인');
  await page.waitForFunction((value) => {
    const box = document.querySelector(value);
    return [...box.querySelectorAll('button')].some((entry) => entry.innerText.trim() === '견적 다시 확인' && !entry.disabled) &&
      (box.innerText.includes('쿠폰 적용 예상 금액') || document.querySelectorAll('main [role=alert]').length > 0);
  }, panel, { timeout: 30000 });
};
const quoted = () => page.evaluate((value) => document.querySelector(`${value} [aria-live]`)?.innerText ?? '', panel);
const shot = async (name, selector = panel) => {
  await page.evaluate((value) => document.querySelector(value).scrollIntoView({ block: 'start' }), selector);
  await page.screenshot({ path: `${evidence}/${name}.png` });
};
async function openCart() {
  await page.goto(`${web}/cart`, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.cart-items'), undefined, { timeout: 60000 });
  await arm();
}

// 1. 예약 뒤 본인이 쓸 수 있는 쿠폰만 종류별로 보인다
await login('customer', 'customer');
await openCart();
assert.equal(await text(panel), '');
await press('결제 준비 · 15분 재고 예약');
await has(panel, '쿠폰 적용 견적');
await page.waitForFunction(() => document.querySelectorAll('#promotion-goods-grant option').length > 1, undefined, { timeout: 30000 });
const hold = await ok('/customer/checkout/reservations/active', { cookie: customer });
const base = hold.quote;
const at = (find) => base.shipments.findIndex(find);
const slot = { chili: at((part) => part.sellerId === m.sellerA), garlic: at((part) => part.shippingWon === 0),
  powder: at((part) => part.shippingMode === 'owool_fulfillment') };
assert.deepEqual([base.goodsWon, base.shippingWon, base.totalWon], [128000, 6000, 134000]);
const options = (id) => page.evaluate((value) => [...document.querySelectorAll(`${value} option`)].map((entry) => entry.innerText), id);
const goodsOptions = (await options('#promotion-goods-grant')).sort();
assert.equal(goodsOptions.length, 4);
for (const [index, terms] of [/^W43 고추 3\.33% — 3\.33% 할인\(최대 10,000원\) · 대상 상품 한정 · 46,000원 이상 · \d+\. \d+\. \d\d:\d\d까지$/,
  /^W43 백만원 이상 — 9,000원 할인 · 1,000,000원 이상 · /, /^W43 상품 5천원 — 5,000원 할인 · /].entries()) assert.match(goodsOptions[index], terms);
const supportOptions = await options(`#support-grant-${slot.chili}`);
assert.equal(supportOptions.length, 2);
assert.match(supportOptions[1], /^W43 배송비 5천원 — 배송비 최대 5,000원 지원 · /);
// 쿠폰 칸은 위 견적과 같은 발송 이름을 쓰고, 주문 버튼보다 먼저 나온다
const named = await page.evaluate(() => [...document.querySelectorAll('[aria-label="현재 장바구니 견적"] li strong')].map((entry) => entry.innerText));
assert.deepEqual(await page.evaluate((value) => [...document.querySelectorAll(`${value} legend`)]
  .map((entry) => entry.innerText.split(' · 배송비')[0]), panel), named);
assert.match(named[slot.garlic], /^판매자 직접 발송 \d · .*마늘$/);
const whole = await text();
assert.ok(whole.indexOf('쿠폰 적용 견적') < whole.indexOf('결제대기 주문 생성'));
assert.deepEqual(await page.evaluate((index) => [`#support-grant-${index}`, `#support-code-${index}`]
  .map((id) => document.querySelector(id).disabled), slot.garlic), [true, true]);
seen.panel = await text(panel);
seen.legends = await page.evaluate((value) => [...document.querySelectorAll(`${value} legend`)].map((entry) => entry.innerText), panel);
await shot('panel');
passes.push('list');

// 2. 상품 쿠폰 1장과 묶음별 배송 지원을 함께 계산하고, 원 단위 배분이 서버와 같다
const share = {}; share[slot.chili] = 1797; share[slot.garlic] = 2500; share[slot.powder] = 703;
await page.selectOption('#promotion-goods-grant', (await ok('/customer/promotions/coupons', { cookie: customer }))
  .find((entry) => entry.campaignId === ids.fixed).grantId);
await preview();
const first = await quoted();
for (const [index, amount] of Object.entries(share)) assert.match(first, new RegExp(`${named[index]} · 상품 할인 ${won(amount)} · 배송비 지원 0원`));
assert.ok(first.includes(`예상 결제금액 ${won(129000)}`), first);
const supportGrant = (await ok('/customer/promotions/coupons', { cookie: customer })).find((entry) => entry.campaignId === ids.support).grantId;
await page.selectOption(`#support-grant-${slot.chili}`, supportGrant);
assert.equal(await quoted(), '', 'changing a coupon must drop the old quote');
await page.fill(`#support-code-${slot.powder}`, '  w43-ship ');
await preview();
const both = await quoted();
assert.ok(both.includes(`상품 할인 ${won(5000)} · 배송비 지원 ${won(5000)}`) && both.includes(`예상 결제금액 ${won(124000)}`), both);
assert.ok((await text()).includes(`서버 재확인 예정 금액 ${won(124000)}`));
seen.quote = both;
await shot('quote');
passes.push('totals');

// 3. 목록과 코드는 서로 비우고, 코드는 공백·소문자를 허용하며, 정률은 1원 미만을 버린다
await page.fill('#promotion-goods-code', ' w43-goods ');
assert.equal(await page.evaluate(() => document.querySelector('#promotion-goods-grant').value), '');
await preview();
assert.ok((await quoted()).includes(`예상 결제금액 ${won(124000)}`));
await page.selectOption('#promotion-goods-grant', (await ok('/customer/promotions/coupons', { cookie: customer }))
  .find((entry) => entry.campaignId === ids.percent).grantId);
assert.equal(await page.evaluate(() => document.querySelector('#promotion-goods-code').value), '');
await preview();
const percent = await quoted();
assert.ok(percent.includes(`상품 할인 ${won(1531)} · 배송비 지원 ${won(5000)}`), percent);
assert.match(percent, new RegExp(`${named[slot.garlic]} · 상품 할인 0원`));
await page.fill(`#support-code-${slot.powder}`, '');
await page.selectOption(`#support-grant-${slot.powder}`, supportGrant);
await preview();
assert.ok((await quoted()).includes(`배송비 지원 ${won(6000)}`));
passes.push('exclusive');

// 4. 쓸 수 없는 쿠폰은 금액에 반영되지 않는다. 안내 문구는 기록해 판정한다
seen.failures = {};
await page.selectOption(`#support-grant-${slot.powder}`, '');
await page.selectOption(`#support-grant-${slot.chili}`, '');
for (const code of ['W43-NONE', 'W43-ENDED', 'W43-FUTURE', 'W43-LAST', 'W43-SHIP', 'ab']) {
  await page.fill('#promotion-goods-code', code);
  await preview();
  assert.equal(await quoted(), '', code);
  seen.failures[code] = await alerts();
  assert.equal(seen.failures[code].length, 1);
}
await page.selectOption('#promotion-goods-grant', (await ok('/customer/promotions/coupons', { cookie: customer }))
  .find((entry) => entry.campaignId === ids.large).grantId);
assert.deepEqual(await alerts(), [], 'changing a coupon clears the old message');
await preview(); seen.failures.minimum = await alerts(); assert.equal(await quoted(), '');
await page.selectOption('#promotion-goods-grant', '');
await page.fill(`#support-code-${slot.powder}`, 'W43-SELLER');
await preview(); seen.failures.target = await alerts(); assert.equal(await quoted(), '');
await page.fill(`#support-code-${slot.powder}`, 'W43-SHIP');
await page.fill(`#support-code-${slot.chili}`, 'W43-SHIP');
await preview(); seen.failures.twice = await alerts(); assert.equal(await quoted(), '');
await shot('failure', 'main [role=alert]');
await page.fill(`#support-code-${slot.chili}`, '');
for (const mode of ['503', 'lost', '401']) {
  await fault(mode); await preview(); seen.failures[mode] = await alerts(); assert.equal(await quoted(), '');
}
await fault('');
const twice = seen.failures.twice[0]; delete seen.failures.twice;
assert.ok([slot.chili, slot.powder].some((index) => twice === `${named[index]} 배송비 지원: 사용할 수 있는 횟수를 넘었습니다`), twice);
const unknown = '없는 코드이거나 이 칸에 쓸 수 없는 쿠폰입니다. 목록과 코드를 확인해 주세요';
assert.deepEqual(Object.fromEntries(Object.entries(seen.failures).map(([name, [message]]) => [name, message])), {
  'W43-NONE': unknown, 'W43-SHIP': unknown, ab: unknown,
  'W43-ENDED': '상품 할인 쿠폰: 사용 기간이 끝났습니다', 'W43-FUTURE': '상품 할인 쿠폰: 아직 사용 기간이 아닙니다',
  'W43-LAST': '상품 할인 쿠폰: 준비된 수량이 모두 사용됐습니다', minimum: '상품 할인 쿠폰: 대상 상품을 1,000,000원 이상 담아야 합니다',
  target: `${named[slot.powder]} 배송비 지원: 쿠폰 대상 상품이 없습니다`, 503: '쿠폰 견적을 확인하지 못했습니다. 다시 눌러 주세요',
  lost: '연결이 끊겨 쿠폰 견적을 확인하지 못했습니다. 다시 눌러 주세요', 401: '로그아웃한 뒤 구매자 역할로 다시 로그인해 주세요',
});
passes.push('rejects');

// 5. 권한과 다른 고객의 쿠폰
const path = `/customer/checkout/reservations/${hold.id}/promotions/quote`;
const foreign = (await ok('/customer/promotions/coupons', { cookie: fresh }))[0].grantId;
const post = (cookie, body, origin) => call(path, { cookie, method: 'POST', body, origin });
assert.deepEqual([(await call('/customer/promotions/coupons')).status,
  (await call('/customer/promotions/coupons', { cookie: seller })).status, (await post(undefined, {})).status,
  (await post(seller, {})).status, (await post(customer, {}, 'http://invalid.test')).status,
  (await post(fresh, {})).status, (await post(customer, { goodsCoupon: { grantId: foreign } })).status,
  (await post(customer, { goodsCoupon: { grantId: foreign, code: 'W43-GOODS' } })).status], [401, 403, 401, 403, 403, 409, 404, 400]);
passes.push('access');

// 6. 견적 뒤 바꾼 쿠폰이나 중지된 쿠폰으로는 주문되지 않는다
await page.fill(`#support-code-${slot.powder}`, '');
await page.fill('#promotion-goods-code', 'W43-STOP');
await page.waitForFunction(() => document.querySelector('#checkout-address').value, undefined, { timeout: 30000 });
await press('결제대기 주문 생성');
await has('main', '쿠폰 견적을 다시 확인한 뒤 주문을 생성해 주세요');
await preview();
assert.ok((await quoted()).includes(`예상 결제금액 ${won(127000)}`));
await ok(`/promotions/admin/campaigns/${ids.stop}/stop`, { cookie: admin, method: 'POST', body: { reason: 'W43 QA' } });
await press('결제대기 주문 생성');
await has('main', '견적을 다시 확인해 주세요');
assert.equal(await quoted(), '', 'a refused order drops the old quote');
await preview();
assert.ok((await alerts()).includes('상품 할인 쿠폰: 운영자가 중지한 쿠폰입니다'));
passes.push('stopped');

// 틀린 코드를 한꺼번에 보내도 15분에 10번까지만 받는다(앞에서 이미 3번 틀렸다)
const guess = (code) => post(customer, { goodsCoupon: { code } });
const burst = (await Promise.all(Array.from({ length: 40 }, (_, index) => guess(`WRONG-${index}`)))).map(({ status }) => status);
assert.deepEqual([burst.filter((status) => status === 404).length, burst.filter((status) => status === 429).length], [7, 33]);
await page.fill('#promotion-goods-code', 'W43-GOODS');
await preview();
assert.ok((await alerts()).includes('틀린 쿠폰 코드를 여러 번 입력해 잠시 막혔습니다. 15분 뒤 다시 시도해 주세요'));
await shot('limited', 'main [role=alert]');
passes.push('limited');

// 7. 예약을 풀고 다시 잡으면 이전 선택이 남지 않는다
await press('예약 해제');
await page.waitForFunction((value) => !document.querySelector(value), panel, { timeout: 30000 });
await press('결제 준비 · 15분 재고 예약');
await has(panel, '쿠폰 적용 견적');
await page.waitForFunction(() => document.querySelectorAll('#promotion-goods-grant option').length > 1, undefined, { timeout: 30000 });
assert.equal(await page.evaluate(() => document.querySelector('#promotion-goods-code').value), '');
assert.deepEqual(await alerts(), [], 'a new hold starts without old messages');
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: false });
seen.narrow = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
await shot('narrow');
await page.cdp('Emulation.clearDeviceMetricsOverride', {});
assert.ok(seen.narrow[1] === 430 && seen.narrow[0] <= 430, 'no sideways scroll at 430px');
passes.push('renew');

// 8. 코드가 막혀도 보유 쿠폰은 쓸 수 있고, 견적과 같은 금액으로 주문되며, 쓴 쿠폰은 목록에서 사라진다
const again = await ok('/customer/checkout/reservations/active', { cookie: customer });
await page.selectOption('#promotion-goods-grant', (await ok('/customer/promotions/coupons', { cookie: customer }))
  .find((entry) => entry.campaignId === ids.fixed).grantId);
await page.selectOption(`#support-grant-${slot.chili}`, supportGrant);
await page.selectOption(`#support-grant-${slot.powder}`, supportGrant);
await preview();
await page.waitForFunction(() => document.querySelector('#checkout-address').value, undefined, { timeout: 30000 });
await press('결제대기 주문 생성');
await has('main', `서버 확정 금액 ${won(123000)}`);
assert.ok((await text()).includes(`상품 할인 ${won(5000)} · 배송비 지원 ${won(6000)}이 적용됐습니다`));
const left = (await ok('/customer/promotions/coupons', { cookie: customer })).map((entry) => entry.title).sort();
assert.deepEqual(left, ['W43 고추 3.33%', 'W43 백만원 이상']);
assert.equal(await text(panel), '', 'coupons cannot change after the order');
await shot('after-order', '#pending-order-heading');
assert.equal(again.quote.totalWon, 134000);
await page.goto(`${web}/cart`, { timeout: 60000 });
await has('main', `서버 확정 금액 ${won(123000)}`);
assert.equal(await text(panel), '');
passes.push('order');

await writeFile(`${evidence}/result.json`, JSON.stringify({ passes, seen }, null, 1));
console.log(`W43_BROWSER_PASS=${passes.length} ${JSON.stringify(seen, null, 1)}`);
