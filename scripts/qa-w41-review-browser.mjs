// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w41fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150041-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W41 review check', { profileId });
const page = task.page('p1');
const line = m.shipped;
const card = 'section[aria-label$="고객지원"]';
const textId = `#review-text-${line.optionId}`;
const ratingId = `#review-rating-${line.optionId}`;
const imageId = `#review-image-${line.optionId}`;

const call = async (path, { cookie, method = 'GET', body, type = 'application/json', key = randomUUID(), origin = web } = {}) => {
  const response = await fetch(`${api}${path}`, { method, headers: { connection: 'close', ...(cookie ? { cookie } : {}),
    ...(method === 'GET' ? {} : { origin, 'content-type': type, 'idempotency-key': key }) },
  ...(body === undefined ? {} : { body: type === 'application/json' ? JSON.stringify(body) : body }) });
  const json = response.headers.get('content-type')?.includes('json') ? await response.json() : await response.arrayBuffer();
  return { status: response.status, body: json, type: response.headers.get('content-type') };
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
const confirmation = async (cookie = customer) =>
  call(`/customer/support/confirmations/${line.shipmentOrderId}/${line.optionId}`, { cookie });
const publicReviews = async () => (await call(`/catalog/products/${line.productId}/customer-reviews?limit=20`)).body.items;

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
// 실제 조작은 화면에서 하고, 장애만 응답 단계에서 흉내 낸다
const arm = () => page.evaluate(() => {
  if (window.w41) return;
  const real = window.fetch; window.w41 = { mode: '', match: '', sent: [] };
  window.fetch = async (url, init) => {
    const target = String(url);
    if (!target.includes('/customer/support/')) return real(url, init);
    const hit = window.w41.mode && new RegExp(window.w41.match).test(`${init?.method ?? 'GET'} ${target}`);
    if (init?.method && init.method !== 'GET') window.w41.sent.push(init.headers['idempotency-key']);
    if (hit && window.w41.mode === '503') return new Response('{}', { status: 503 });
    const response = await real(url, init);
    if (hit && window.w41.mode === 'lost') throw new TypeError('Failed to fetch');
    return response;
  };
});
const fault = (mode, match = '') => page.evaluate(([value, pattern]) => { Object.assign(window.w41, { mode: value, match: pattern }); }, [mode, match]);
const sent = () => page.evaluate(() => window.w41.sent.splice(0));
const cardText = () => page.evaluate((selector) => document.querySelector(selector)?.innerText ?? '', card);
const shows = (needle) => page.waitForFunction(([selector, value]) =>
  document.querySelector(selector)?.innerText.includes(value), [card, needle], { timeout: 30000 });
const idle = () => page.waitForFunction((selector) =>
  ![...document.querySelectorAll(`${selector} button`)].some((button) => button.disabled), card, { timeout: 30000 });
const press = (label, times = 1) => page.evaluate(([selector, value, count]) => {
  const button = [...document.querySelectorAll(`${selector} button`)].find((entry) => entry.innerText.trim() === value);
  for (let index = 0; index < count; index += 1) button.click();
}, [card, label, times]);
const submit = (selector) => page.evaluate((value) => document.querySelector(value).closest('form').requestSubmit(), selector);
const shot = async (name, selector = card) => {
  await page.evaluate((value) => document.querySelector(value).scrollIntoView({ block: 'center' }), selector);
  await page.screenshot({ path: `${evidence}/${name}.png` });
};
async function openOrder(orderId, wait = 'orders') {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await page.waitForSelector('ul[aria-label="결제를 마친 주문"] li button', { timeout: 60000 });
  await arm();
  await page.fill('#pending-order-id', orderId);
  await submit('#pending-order-id');
  await page.waitForFunction((id) => document.body.innerText.includes(`주문 번호 ${id}`), orderId, { timeout: 30000 });
  if (wait === 'card') await page.waitForFunction((selector) => {
    const shown = document.querySelector(selector);
    return shown && !/확인 중/.test(shown.innerText);
  }, card, { timeout: 30000 });
}

// 1. 출고 전 품목에는 구매확정이 없고, 출고 품목은 실패·유실·연속 누름에도 한 번만 확정된다
await login('customer', 'customer');
await openOrder(m.ready.orderId);
assert.equal(await cardText(), '');
await openOrder(line.orderId, 'card');
await fault('503', 'POST .*confirmations');
await press('구매확정');
await shows('결과를 확인하지 못했습니다');
await idle();
await fault('lost', 'POST .*confirmations');
await press('구매확정');
await page.waitForFunction(() => window.w41.sent.length === 2, undefined, { timeout: 30000 });
await idle();
assert.equal((await confirmation()).status, 200);
await fault('');
await press('구매확정', 2);
await shows('구매확정됨 · 리뷰 미작성');
const confirmKeys = await sent();
assert.equal(new Set(confirmKeys).size, 1);
observations.confirmed = await cardText();
await shot('confirmed');
passes.push('only a shipped line can be confirmed, once, through failures and double clicks');

// 2. 리뷰: 공백 차단, 실패·유실 뒤 같은 요청으로 한 건만
await page.fill(textId, '   ');
await submit(textId);
await shows('리뷰 내용을 입력해 주세요');
assert.equal(`#${await page.evaluate(() => document.activeElement.id)}`, textId);
assert.deepEqual(await sent(), []);
const body = '산지 <b>직송</b>이라 싱싱합니다\n다음에도 사겠습니다';
await page.selectOption(ratingId, '4');
await page.fill(textId, body);
await fault('503', 'POST .*reviews$');
await submit(textId);
await shows('리뷰 결과를 확인하지 못했습니다');
await idle();
assert.equal(await page.evaluate((id) => document.querySelector(id).value, textId), body);
await fault('lost', 'POST .*reviews$');
await submit(textId);
await page.waitForFunction(() => window.w41.sent.length === 2, undefined, { timeout: 30000 });
await idle();
await fault('');
await submit(textId);
await shows('리뷰를 저장했습니다');
assert.equal(new Set(await sent()).size, 1);
const { reviewId } = (await confirmation()).body;
const own = async () => (await call(`/customer/support/reviews/${reviewId}`, { cookie: customer })).body;
assert.deepEqual([(await own()).version, (await own()).rating, (await own()).body], [1, 4, body]);
assert.deepEqual(await publicReviews(), []);
passes.push('a blank review is stopped and retries leave one private review');

// 3. 사진: 형식·크기 차단, 유실 재시도 1장, 최대 5장
const photo = (label) => page.evaluate((value) => {
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
  const draw = canvas.getContext('2d');
  draw.fillStyle = '#2f7d4f'; draw.fillRect(0, 0, 320, 200);
  draw.fillStyle = '#ffffff'; draw.font = '28px sans-serif'; draw.fillText(value, 40, 110);
  return canvas.toDataURL('image/png').split(',')[1];
}, label);
const files = [];
for (let index = 1; index <= 6; index += 1) {
  files.push(`${root}/photo-${index}.png`);
  await writeFile(files.at(-1), Buffer.from(await photo(`W41 PHOTO ${index}`), 'base64'));
}
await writeFile(`${root}/fake.png`, 'not an image');
await writeFile(`${root}/note.txt`, 'text');
await writeFile(`${root}/big.png`, Buffer.alloc(5 * 1024 * 1024 + 1));
const upload = async (file) => { await page.setInputFiles(imageId, [file]); await submit(imageId); };
for (const name of ['note.txt', 'big.png']) {
  await upload(`${root}/${name}`);
  await shows('PNG·JPEG·WebP 사진을 5MiB 이내로 선택해 주세요');
}
assert.deepEqual(await sent(), []);
await upload(`${root}/fake.png`);
await page.waitForFunction(() => window.w41.sent.length === 1, undefined, { timeout: 30000 });
await idle();
await shows('사진 파일을 읽을 수 없습니다. 다른 사진을 선택해 주세요');
await sent();
await fault('lost', 'POST .*images$');
await upload(files[0]);
await page.waitForFunction(() => window.w41.sent.length === 1, undefined, { timeout: 30000 });
await idle();
await fault('');
await submit(imageId);
await shows('리뷰 사진을 등록했습니다');
assert.equal(new Set(await sent()).size, 1);
assert.equal((await own()).images.length, 1);
for (const [index, file] of files.slice(1, 5).entries()) {
  if (index === 3) { // 다른 창에서 5장째가 먼저 등록된 경우
    assert.equal((await call(`/customer/support/reviews/${reviewId}/images`, { cookie: customer, method: 'POST',
      type: 'image/png', body: await readFile(file) })).status, 200);
    await upload(files[5]);
    await shows('리뷰 사진은 최대 5장까지 등록할 수 있습니다');
    break;
  }
  const before = (await own()).images.length;
  await upload(file);
  await page.waitForFunction(([selector, count]) => document.querySelectorAll(`${selector} > .review-photo-list > li`).length === count, [card, before + 1], { timeout: 30000 });
  await idle();
}
assert.equal((await own()).images.length, 5);
await openOrder(line.orderId, 'card');
await shows('리뷰 사진 5장을 모두 등록했습니다');
assert.equal(await page.evaluate((id) => document.querySelector(id), imageId), null);
await page.waitForFunction((selector) => {
  const images = [...document.querySelectorAll(`${selector} .review-photo-list img`)];
  return images.length === 5 && images.every((image) => image.complete && image.naturalWidth > 0);
}, card, { timeout: 30000 });
observations.withPhotos = await cardText();
assert.ok(['사진 1', '사진 5'].every((label) => observations.withPhotos.includes(label)));
assert.doesNotMatch(observations.withPhotos, /바이트/);
await shot('five-photos');
const previewPath = await page.evaluate((selector) => new URL(document.querySelector(`${selector} a[href*="/preview"]`).href).pathname, card);
assert.deepEqual([(await call(previewPath, { cookie: customer })).type, (await call(previewPath, { cookie: fresh })).status,
  (await call(previewPath)).status], ['image/webp', 404, 401]);
passes.push('bad files are refused, a lost upload stays one photo, and the sixth is stopped');

// 4. 다시 들어와도 리뷰와 사진이 복원되고, 승인 뒤 상품 화면에 나온다
await openOrder(line.orderId, 'card');
await page.waitForFunction(([id, value]) => document.querySelector(id)?.value === value, [textId, body], { timeout: 30000 });
assert.equal(await page.evaluate((id) => document.querySelector(id).value, ratingId), '4');
assert.equal(await page.evaluate((selector) => document.querySelectorAll(`${selector} > .review-photo-list > li`).length, card), 5);
await fetch('http://127.0.0.1:9093/ok', { method: 'POST' });
const approve = async () => (await call(`/admin/support/reviews/${reviewId}/approve`,
  { cookie: admin, method: 'POST', body: { version: (await own()).version } })).status;
assert.equal(await approve(), 200);
await openOrder(line.orderId, 'card');
await shows('구매확정됨 · 리뷰 공개됨');
observations.approved = await cardText();
await shot('approved');
await page.goto(`${web}/products/${line.productId}`, { timeout: 60000 });
const reviews = 'section[aria-labelledby="customer-reviews-title"]';
await page.waitForFunction((selector) => {
  const images = [...document.querySelectorAll(`${selector} img`)];
  images.forEach((image) => image.scrollIntoView());
  return images.length === 5 && images.every((image) => image.complete && image.naturalWidth > 0);
}, reviews, { timeout: 40000 });
observations.product = await page.evaluate((selector) => document.querySelector(selector).innerText, reviews);
assert.ok(observations.product.includes('<b>직송</b>') && observations.product.includes('평점 4점'));
assert.doesNotMatch(observations.product, /qa\+|가상고객/);
await shot('product', reviews);
passes.push('a revisit restores the review and photos, and approval publishes them without identity');

// 5. 수정하면 다시 검토 대기, 숨긴 리뷰는 고칠 수 없다, 좁은 화면
await openOrder(line.orderId, 'card');
await page.waitForSelector(textId, { timeout: 30000 });
await page.selectOption(ratingId, '2');
await page.fill(textId, '다시 보니 보통입니다');
await submit(textId);
await shows('리뷰를 저장했습니다');
assert.match(await cardText(), /리뷰 검토 대기/);
observations.photosAfterEdit = (await cardText()).match(/확인됨|확인 대기/g);
assert.deepEqual(await publicReviews(), []);
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: false });
observations.narrow = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
await shot('narrow');
await page.cdp('Emulation.clearDeviceMetricsOverride', {});
assert.ok(observations.narrow[0] <= observations.narrow[1], 'no sideways scroll at 430px');
assert.equal((await call(`/admin/support/reviews/${reviewId}/hide`, { cookie: admin, method: 'POST', body: { reason: 'W41 숨김 사유' } })).status, 200);
await page.fill(textId, '숨긴 뒤 수정 시도');
await submit(textId);
await shows('숨김 처리된 리뷰라 저장하지 못했습니다');
await shows('사유: W41 숨김 사유');
assert.equal(await page.evaluate((id) => document.querySelector(id), textId), null);
await openOrder(line.orderId, 'card');
await shows('운영자에 의해 숨김 처리된 리뷰입니다');
await shows('사유: W41 숨김 사유');
observations.hidden = await cardText();
assert.equal(await page.evaluate((id) => document.querySelector(id), textId), null);
await shot('hidden');
passes.push('an edit returns to review and a hidden review can no longer be changed');

// 6. 조회 실패 안내와 권한 경계
await page.goto(`${web}/account/customer`, { timeout: 60000 });
await page.waitForSelector('ul[aria-label="결제를 마친 주문"] li button', { timeout: 60000 });
await arm();
await shows('구매확정됨');
await fault('503', 'GET .*confirmations');
await page.fill('#pending-order-id', m.ready.orderId);
await submit('#pending-order-id');
await page.waitForFunction((id) => document.body.innerText.includes(`주문 번호 ${id}`), m.ready.orderId, { timeout: 30000 });
await page.fill('#pending-order-id', line.orderId);
await submit('#pending-order-id');
await shows('구매확정 상태를 불러오지 못했습니다');
assert.equal(await page.evaluate((selector) => [...document.querySelectorAll(`${selector} button`)].find((entry) => entry.innerText.trim() === '구매확정').disabled, card), true);
await fault('');
await press('구매확정 상태 다시 조회');
await shows('구매확정됨');
const confirmBody = { orderId: line.orderId, shipmentOrderId: line.shipmentOrderId, optionId: line.optionId };
const post = async (path, options) => (await call(path, { method: 'POST', ...options })).status;
assert.deepEqual([
  await post('/customer/support/confirmations', { cookie: fresh, body: confirmBody }),
  await post('/customer/support/confirmations', { cookie: customer, body: { orderId: m.ready.orderId, shipmentOrderId: m.ready.shipmentOrderId, optionId: m.ready.optionId } }),
  await post('/customer/support/confirmations', { cookie: customer, body: confirmBody }),
  await post('/customer/support/confirmations', { cookie: seller, body: confirmBody }),
  await post('/customer/support/confirmations', { body: confirmBody }),
  await post('/customer/support/confirmations', { cookie: customer, body: confirmBody, origin: 'https://untrusted.invalid' }),
  (await confirmation(fresh)).status, (await call(`/customer/support/reviews/${reviewId}`, { cookie: fresh })).status,
  (await call(`/customer/support/reviews/${reviewId}`, { cookie: fresh, method: 'PUT', body: { rating: 1, text: '가' } })).status,
  await post(`/customer/support/reviews/${reviewId}/images`, { cookie: fresh, type: 'image/png', body: await readFile(files[0]) }),
], [404, 404, 409, 403, 401, 403, 404, 404, 404, 404]);
passes.push('lookup failure can be retried and other accounts cannot confirm, read or edit');

// 7. 저장된 주문이 늦게 열려도 그사이 입력한 번호가 남고, 그 번호로 조회된다
await page.evaluate((id) => sessionStorage.setItem('owool-checkout-order-id', id), line.orderId);
await page.goto(`${web}/account/customer`, { timeout: 60000 });
await page.waitForSelector('#pending-order-id', { timeout: 60000 });
await page.fill('#pending-order-id', m.ready.orderId);
observations.typedBeforeAutoOpen = !(await page.evaluate((id) => document.body.innerText.includes(`주문 번호 ${id}`), line.orderId));
await page.waitForFunction((id) => document.body.innerText.includes(`주문 번호 ${id}`), line.orderId, { timeout: 30000 });
assert.equal(await page.evaluate(() => document.querySelector('#pending-order-id').value), m.ready.orderId);
await submit('#pending-order-id');
await page.waitForFunction((id) => document.body.innerText.includes(`주문 번호 ${id}`), m.ready.orderId, { timeout: 30000 });
passes.push('an order that opens by itself leaves the typed number alone');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W41', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W41_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
