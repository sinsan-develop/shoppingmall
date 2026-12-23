// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w28r-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.admin, 'qa+a0150028-support-admin@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W28 review operation check', { profileId });
const page = task.page('p1');
const visible = (needle, timeout = 30000) => page.waitForFunction(
  (value) => document.body.innerText.includes(value), needle, { timeout });
const text = (selector) => page.evaluate((value) => document.querySelector(value)?.innerText ?? '', selector);
const listText = () => text('section[aria-labelledby="admin-reviews-list-title"]');
const detailText = () => text('section[aria-labelledby="admin-review-detail-title"]');
const shot = (name) => page.screenshot({ path: `${evidence}/${name}.png` });
const gate = async (mode) => {
  const state = await (await fetch(`http://127.0.0.1:9093/${mode}`, { method: 'POST' })).json();
  assert.equal(state.mode, mode);
  return state;
};
// 읽기 요청의 연결이 끊긴 경우에만 한 번 다시 연결하고 횟수를 남긴다. 응답 판정은 그대로다.
const read = (url) => fetch(url).catch(() => {
  observations.reconnects = (observations.reconnects ?? 0) + 1;
  return fetch(url);
});
const publicReviews = async () =>
  (await (await read(`${api}/catalog/products/${m.productId}/customer-reviews?limit=20`)).json()).items;
const submitForm = (selector) => page.evaluate((value) => {
  document.querySelector(value).closest('form').requestSubmit();
}, selector);
const clickButton = (label) => page.evaluate((value) => {
  const button = [...document.querySelectorAll('button')].find((item) => item.innerText.trim() === value);
  if (!button || button.disabled) throw new Error(`button unavailable: ${value}`);
  button.click();
}, label);

async function login(role) {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
    `${api}/auth/logout`);
  await page.reload({ timeout: 60000 });
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', role);
  await page.fill('#login-email', c[role]);
  await page.fill('#login-password', c.password);
  await submitForm('#login-email');
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
async function openCustomerReview() {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await page.waitForFunction(() => Object.keys(document.querySelector('#pending-order-id') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.fill('#pending-order-id', m.orderId);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await submitForm('#pending-order-id');
    await page.waitForFunction(() => /결제 확인 완료|주문 상태를 불러오지 못했습니다/.test(document.body.innerText),
      undefined, { timeout: 20000 });
    if ((await page.evaluate(() => document.body.innerText)).includes('결제 확인 완료')) return;
    observations.orderLookupRetries = (observations.orderLookupRetries ?? 0) + 1;
  }
  throw new Error('order lookup failed twice');
}
async function openAdminReview(needle, status) {
  await page.goto(`${web}/account/admin/support/reviews`, { timeout: 60000 });
  await visible('리뷰·신고·수정 이력', 60000);
  if (status) await page.selectOption('#admin-review-status', status);
  await page.waitForFunction((value) => document.querySelector(
    'section[aria-labelledby="admin-reviews-list-title"] ul')?.innerText.includes(value), needle, { timeout: 20000 });
  await page.click('section[aria-labelledby="admin-reviews-list-title"] ul button');
  await page.waitForFunction((value) => document.querySelector(
    'section[aria-labelledby="admin-review-detail-title"]')?.innerText.includes(value), needle, { timeout: 20000 });
}
async function openProduct() {
  await page.goto(`${web}/products/${m.productId}`, { timeout: 60000 });
  await page.waitForFunction(() => {
    const section = document.querySelector('section[aria-labelledby="customer-reviews-title"]');
    return section && !section.innerText.includes('불러오는 중');
  }, undefined, { timeout: 60000 });
  await page.evaluate(() => document.querySelector('#customer-reviews-title').scrollIntoView());
  return text('section[aria-labelledby="customer-reviews-title"]');
}

// 1. 고객 QA 계정: 화면에서 구매확정·리뷰·사진 등록
const original = 'W28 사진 리뷰 원문';
await login('customer');
await openCustomerReview();
await page.waitForFunction(() => [...document.querySelectorAll('button')]
  .some((item) => item.innerText.trim() === '구매확정' && !item.disabled), undefined, { timeout: 30000 });
await clickButton('구매확정');
await page.waitForSelector(`#review-text-${m.optionId}`);
await page.selectOption(`#review-rating-${m.optionId}`, '4');
await page.fill(`#review-text-${m.optionId}`, original);
await submitForm(`#review-text-${m.optionId}`);
await visible('리뷰를 저장했습니다');
const png = await page.evaluate(() => {
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
  const draw = canvas.getContext('2d');
  draw.fillStyle = '#2f7d4f'; draw.fillRect(0, 0, 320, 200);
  draw.fillStyle = '#ffffff'; draw.font = '28px sans-serif'; draw.fillText('W28 QA PHOTO', 50, 110);
  return canvas.toDataURL('image/png').split(',')[1];
});
await writeFile(`${root}/review-photo.png`, Buffer.from(png, 'base64'));
await page.setInputFiles(`#review-image-${m.optionId}`, [`${root}/review-photo.png`]);
await submitForm(`#review-image-${m.optionId}`);
await visible('리뷰 사진을 등록했습니다');
assert.match(await openProduct(), /공개된 리뷰가 없습니다/);
passes.push('customer submits a photo review and it stays private before approval');

// 2. 고객·판매자 QA 계정은 운영 화면을 볼 수 없다
for (const role of ['customer', 'seller']) {
  if (role !== 'customer') await login(role);
  await page.goto(`${web}/account/admin/support/reviews`, { timeout: 60000 });
  await visible('운영자 로그인 후 이용할 수 있습니다', 60000);
  assert.equal(await page.evaluate(() => Boolean(document.querySelector('#admin-review-status'))), false);
  assert.equal(await page.evaluate(async (url) =>
    (await fetch(url, { credentials: 'include' })).status, `${api}/admin/support/reviews?limit=20`), 403);
}
passes.push('customer and seller QA accounts are refused by the page and API');

// 3. 관리자 QA 계정: 미리보기, 검사 장애, 감염 응답, 정상 공개
await login('admin');
await openAdminReview(original);
const preview = await page.evaluate(() =>
  document.querySelector('a[href*="/admin/support/reviews/"][href*="/preview"]').href);
assert.deepEqual(await page.evaluate(async (url) => {
  const response = await fetch(url, { credentials: 'include' });
  return [response.status, response.headers.get('content-type')];
}, preview), [200, 'image/webp']);
assert.match(await detailText(), /검사 대기/);
for (const mode of ['down', 'found']) {
  await gate(mode);
  await clickButton('승인·이미지 검사');
  await visible('이미지 검사기 또는 저장 파일을 확인할 수 없어 공개를 보류했습니다');
  assert.match(await detailText(), /검토 대기/);
  assert.deepEqual(await publicReviews(), []);
  if (mode === 'found') await shot('admin-scan-held');
  await openAdminReview(original);
  assert.match(await detailText(), /검사 대기/);
}
passes.push('scanner outage and infected verdict both hold the review private');
const gateState = await gate('ok');
await clickButton('승인·이미지 검사');
await visible('검사 통과 리뷰를 공개했습니다', 40000);
assert.match(await detailText(), /검사 통과/);
assert.equal((await listText()).includes(original), false);
await shot('admin-approved');
const [published] = await publicReviews();
assert.equal(published.body, original);
assert.equal(published.imageIds.length, 1);
const publicImage =
  `${api}/catalog/products/${m.productId}/customer-reviews/${published.id}/images/${published.imageIds[0]}`;
assert.ok((await openProduct()).includes(original));
await page.waitForFunction(() => {
  const image = document.querySelector('section[aria-labelledby="customer-reviews-title"] img');
  return image?.complete && image.naturalWidth > 0;
}, undefined, { timeout: 20000 });
await shot('product-photo-review');
passes.push('clean scan publishes text and photo on the product page');

// 4. 공개 뒤 고객이 고치면 다시 비공개·재검토
const edited = 'W28 공개 후 수정한 리뷰';
await login('customer');
await openCustomerReview();
await page.waitForFunction(([id, value]) => document.querySelector(id)?.value === value,
  [`#review-text-${m.optionId}`, original], { timeout: 30000 });
await page.fill(`#review-text-${m.optionId}`, edited);
await submitForm(`#review-text-${m.optionId}`);
await visible('리뷰를 저장했습니다');
assert.deepEqual(await publicReviews(), []);
assert.equal((await read(publicImage)).status, 404);
passes.push('editing a published review withdraws text and photo until re-approval');

// 5. 관리자가 상세를 보는 사이 고객이 내용을 바꾸면 승인을 거절하고, 다시 확인한 버전만 공개한다
await login('admin');
await openAdminReview(edited);
const swapped = 'W28 관리자가 보지 못한 내용';
const session = await fetch(`${api}/auth/login`, { method: 'POST',
  headers: { 'content-type': 'application/json', origin: web },
  body: JSON.stringify({ email: c.customer, password: c.password, role: 'customer' }) });
assert.ok(session.ok);
const put = await fetch(`${api}/customer/support/reviews/${published.id}`, { method: 'PUT', headers: {
  'content-type': 'application/json', origin: web, 'idempotency-key': randomUUID(),
  cookie: session.headers.get('set-cookie').split(';')[0] }, body: JSON.stringify({ rating: 1, text: swapped }) });
assert.equal(put.status, 200);
assert.equal((await detailText()).includes(swapped), false);
await clickButton('승인·이미지 검사');
await page.waitForFunction(() => /공개했습니다|버전이 바뀌었습니다|보류했습니다/.test(
  document.querySelector('section[aria-labelledby="admin-review-detail-title"] [role=status]')?.innerText ?? ''),
undefined, { timeout: 40000 });
observations.staleApproval = { adminSaw: edited,
  message: await text('section[aria-labelledby="admin-review-detail-title"] [role=status]'),
  publicNow: (await publicReviews()).map((item) => item.body) };
await shot('stale-approval');
assert.match(observations.staleApproval.message, /리뷰 버전이 바뀌었습니다/);
assert.deepEqual(observations.staleApproval.publicNow, []);
await openAdminReview(swapped);
await clickButton('승인·이미지 검사');
await visible('검사 통과 리뷰를 공개했습니다', 40000);
assert.deepEqual((await publicReviews()).map((item) => item.body), [swapped]);
passes.push('approval of an unseen edit is refused and only the re-read version is published');

// 6. 숨김: 빈 사유 차단, 사유 저장, 글·사진 비공개, 고객 화면 안내
const live = (await publicReviews())[0]?.body ?? swapped;
await openAdminReview(live, (await publicReviews()).length ? 'APPROVED' : 'PENDING');
await page.fill('#admin-review-hide-reason', '   ');
await submitForm('#admin-review-hide-reason');
const blank = await page.evaluate(async (url) => (await fetch(url, { method: 'POST', credentials: 'include',
  headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
  body: JSON.stringify({ reason: '   ' }) })).status, `${api}/admin/support/reviews/${published.id}/hide`);
assert.equal(blank, 400);
const reason = 'W28 운영 정책 위반 숨김';
await page.fill('#admin-review-hide-reason', reason);
await submitForm('#admin-review-hide-reason');
await visible('사유를 기록하고 리뷰를 숨겼습니다');
await openAdminReview(live, 'HIDDEN');
const hidden = await detailText();
assert.ok(hidden.includes(reason));
assert.equal(hidden.includes('사유 기록 후 숨김'), false);
await shot('admin-hidden');
assert.match(await openProduct(), /공개된 리뷰가 없습니다/);
assert.equal((await read(publicImage)).status, 404);
await login('customer');
await openCustomerReview();
await visible('운영자에 의해 숨김 처리된 리뷰입니다');
passes.push('hide needs a reason, removes text and photo, and tells the customer');

await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
  `${api}/auth/logout`);
await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W28', systemId: m.systemId,
  profile: profileId, realScanner: gateState.realScanner, passes, observations }, null, 2));
console.log(`W28_BROWSER_PASS=${passes.length} ${JSON.stringify(observations)}`);
