// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w29r-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.admin, 'qa+a0150029-support-admin@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W29 claim decision check', { profileId });
const page = task.page('p1');
const detailBox = 'section[aria-labelledby="claim-detail-heading"]';
const listBox = 'section[aria-labelledby="claim-list-heading"]';
const visible = (needle, timeout = 30000) => page.waitForFunction(
  (value) => document.body.innerText.includes(value), needle, { timeout });
const inside = (box, needle, timeout = 30000) => page.waitForFunction(
  ([selector, value]) => document.querySelector(selector)?.innerText.includes(value), [box, needle], { timeout });
const text = (selector) => page.evaluate((value) => document.querySelector(value)?.innerText ?? '', selector);
const shot = (name) => page.screenshot({ path: `${evidence}/${name}.png` });
const submitForm = (selector) => page.evaluate((value) => {
  document.querySelector(value).closest('form').requestSubmit();
}, selector);
const hydrated = (selector) => page.waitForFunction((value) =>
  Object.keys(document.querySelector(value) ?? {}).some((key) => key.startsWith('__reactProps$')),
selector, { timeout: 60000 });

// 읽기 요청의 연결이 끊긴 경우에만 한 번 다시 연결하고 횟수를 남긴다. 응답 판정은 그대로다.
const call = async (session, path, init = {}) => {
  const send = () => fetch(api + path, { ...init, headers: { origin: web, cookie: session, ...init.headers } });
  return init.method ? send() : send().catch(() => {
    observations.reconnects = (observations.reconnects ?? 0) + 1;
    return send();
  });
};
async function session(role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[role], password: c.password, role }) });
  assert.ok(response.ok, `${role} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const send = async (cookie, path, body, headers = {}) => call(cookie, path, { method: 'POST',
  headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID(), ...headers },
  body: Buffer.isBuffer(body) ? body : JSON.stringify(body) });
// 직접 호출하는 결정은 그 시점의 최신 버전을 본 것으로 보낸다.
const directDecision = async (id, body) => send(admin, `/admin/support/claims/${id}/decision`,
  { ...body, version: (await claimOf(admin, id)).version });
const claimOf = async (cookie, id) => (await call(cookie, `/admin/support/claims/${id}`)).json();

async function login(role) {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
    `${api}/auth/logout`);
  await page.reload({ timeout: 60000 });
  await hydrated('.account-form');
  await page.selectOption('#login-role', role);
  await page.fill('#login-email', c[role]);
  await page.fill('#login-password', c.password);
  await submitForm('#login-email');
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
async function openCustomerOrder() {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await hydrated('#pending-order-id');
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
async function customerClaim(kind, code, reason) {
  await page.waitForSelector(`#claim-reason-${m.optionId}`);
  await page.selectOption(`#claim-kind-${m.optionId}`, kind);
  await page.selectOption(`#claim-code-${m.optionId}`, code);
  await page.fill(`#claim-reason-${m.optionId}`, reason);
  const ids = async () => (await (await call(customer, '/customer/support/claims?limit=20')).json()).items;
  const previous = (await ids()).map((item) => item.id);
  // 접수 안내는 주문을 다시 불러오면서 사라질 수 있어, 표시 여부는 기록하고 저장 결과로 판정한다.
  await page.evaluate(() => {
    window.w29Notice = [];
    window.w29Timer = setInterval(() => {
      const shown = document.body.innerText.includes('클레임을 접수했습니다');
      window.w29Notice.push([Math.round(performance.now()), shown]);
    }, 10);
  });
  await submitForm(`#claim-reason-${m.optionId}`);
  let created;
  for (let attempt = 0; attempt < 40 && !created; attempt += 1) {
    await new Promise((done) => setTimeout(done, 250));
    created = (await ids()).find((item) => !previous.includes(item.id));
  }
  assert.ok(created, 'claim saved');
  assert.equal(created.kind, kind);
  await page.waitForFunction((count) => document.querySelectorAll(
    'section[aria-labelledby="customer-claims-title"] ul li').length === count, previous.length + 1, { timeout: 20000 });
  await new Promise((done) => setTimeout(done, 1000));
  const notice = await page.evaluate(() => {
    clearInterval(window.w29Timer);
    const shown = window.w29Notice.filter(([, value]) => value).map(([time]) => time);
    return { visibleMs: shown.length ? shown.at(-1) - shown[0] : 0, stillShown: window.w29Notice.at(-1)[1] };
  });
  (observations.claimNotice ??= []).push(notice);
  return created.id;
}
async function openAdmin(id) {
  await page.goto(`${web}/account/admin/support/claims?id=${id}`, { timeout: 60000 });
  await inside(detailBox, '처리 사건', 60000);
}
async function decide(kind, reason) {
  await page.fill(`#claim-${kind}-reason`, reason);
  await submitForm(`#claim-${kind}-reason`);
}

const customer = await session('customer');
const seller = await session('seller');
const admin = await session('admin');

// 1. 고객 QA 계정: 화면에서 반품·교환 접수와 비공개 증빙 등록
await login('customer');
await openCustomerOrder();
const reasonA = 'W29 훼손 반품 요청';
const a = await customerClaim('RETURN', 'damaged', reasonA);
await page.waitForSelector('section[aria-labelledby="customer-claims-title"] button');
await page.click('section[aria-labelledby="customer-claims-title"] ul button');
await page.waitForSelector('#claim-evidence-file');
const png = await page.evaluate(() => {
  const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 200;
  const draw = canvas.getContext('2d');
  draw.fillStyle = '#8a4b2f'; draw.fillRect(0, 0, 320, 200);
  draw.fillStyle = '#ffffff'; draw.font = '28px sans-serif'; draw.fillText('W29 QA PHOTO', 50, 110);
  return canvas.toDataURL('image/png').split(',')[1];
});
const photo = Buffer.from(png, 'base64');
await writeFile(`${root}/claim-photo.png`, photo);
await page.setInputFiles('#claim-evidence-file', [`${root}/claim-photo.png`]);
await submitForm('#claim-evidence-file');
await visible('비공개 증빙을 등록했습니다');
await openCustomerOrder();
const reasonB = 'W29 오배송 교환 요청';
const b = await customerClaim('EXCHANGE', 'wrong_delivery', reasonB);

// 2. 고객·판매자 QA 계정은 운영 화면을 볼 수 없다
for (const role of ['customer', 'seller']) {
  if (role !== 'customer') await login(role);
  await page.goto(`${web}/account/admin/support/claims?id=${a}`, { timeout: 60000 });
  await visible('운영자 로그인 후 이용할 수 있습니다', 60000);
  assert.equal((await page.evaluate(() => document.body.innerText)).includes(reasonA), false);
  assert.equal(await page.evaluate(async (url) =>
    (await fetch(url, { credentials: 'include' })).status, `${api}/admin/support/claims/${a}`), 403);
}
const refused = await send(seller, `/admin/support/claims/${a}/decision`, { decision: 'reject', reason: '권한 없음', version: 1 });
assert.equal(refused.status, 403);
passes.push('customer and seller QA accounts cannot open or decide claims');

// 3. 관리자 QA 계정: 목록·상세·증빙·필터, 빈 사유 차단
await login('admin');
await page.goto(`${web}/account/admin/support/claims`, { timeout: 60000 });
await inside(listBox, '교환 · 접수됨 · 오배송', 60000);
await inside(listBox, '반품 · 접수됨 · 훼손');
await openAdmin(a);
const before = await text(detailBox);
for (const part of ['접수됨', '반품 · 1개', reasonA, '승인 상품 환불액 0원', 'image/webp', '증빙 추가'])
  assert.ok(before.includes(part), part);
const evidenceUrl = await page.evaluate((box) =>
  document.querySelector(`${box} a[href*="/evidence/"]`).href, detailBox);
assert.deepEqual(await page.evaluate(async (url) => {
  const response = await fetch(url, { credentials: 'include' });
  const image = await createImageBitmap(await response.blob());
  return [response.status, response.headers.get('content-type'), image.width];
}, evidenceUrl), [200, 'image/webp', 320]);
await decide('reject', '   ');
assert.equal((await directDecision(a, { decision: 'reject', reason: '   ' })).status, 400);
assert.equal((await claimOf(admin, a)).status, 'REQUESTED');
passes.push('admin reads reason and private evidence, and a blank reason decides nothing');

// 4. 반려: 사유 저장, 필터, 재방문, 고객 안내, 수량 복원
const rejectReason = 'W29 증빙에서 훼손을 확인할 수 없음';
await decide('reject', rejectReason);
await visible('클레임을 반려했습니다');
await openAdmin(a);
const rejected = await text(detailBox);
for (const part of ['반려', `최종 결정 사유 ${rejectReason}`, '적용 정책 버전 1', '승인 상품 환불액 0원'])
  assert.ok(rejected.includes(part), part);
assert.equal(await page.evaluate(() => Boolean(document.querySelector('#claim-reject-reason'))), false);
await shot('admin-rejected');
await page.selectOption('#claim-status-filter', 'REJECTED');
await page.waitForFunction((box) => {
  const list = document.querySelector(`${box} ul`)?.innerText ?? '';
  return list.includes('반품 · 반려 · 훼손') && !list.includes('교환');
}, listBox, { timeout: 20000 });
await login('customer');
await openCustomerOrder();
await page.waitForSelector(`#claim-quantity-${m.optionId}`);
assert.equal(await page.evaluate((id) => document.querySelector(id).max, `#claim-quantity-${m.optionId}`), '1');
await page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby="customer-claims-title"] ul button')]
  .find((item) => item.innerText.includes('반려')).click());
await inside('section[aria-labelledby="customer-claim-detail-title"]', rejectReason);
await shot('customer-rejected');
const reasonD = 'W29 심사 중 변경 확인용';
const d = await customerClaim('CLAIM', 'quality_issue', reasonD);
passes.push('rejection keeps its reason after a revisit, reaches the customer and frees the quantity');

// 5. 두 창의 엇갈린 결정: 먼저 저장된 승인만 남고 화면은 최신 결과로 바뀐다
await login('admin');
await openAdmin(b);
const first = await directDecision(b, { decision: 'approve', reason: 'W29 다른 창 승인' });
assert.equal(first.status, 200);
assert.equal((await text(detailBox)).includes('접수됨'), true);
await decide('reject', 'W29 늦은 반려');
await visible('결정 상태가 달라졌습니다. 상세를 다시 확인해 주세요');
await inside(detailBox, '환불 완료');
const conflict = await text(detailBox);
assert.ok(conflict.includes('승인 상품 환불액 23,000원 · 배송비 환불 0원'));
assert.ok(conflict.includes('W29 다른 창 승인'));
assert.equal(conflict.includes('W29 늦은 반려'), false);
await shot('admin-conflict');
passes.push('a late opposite decision is refused and the screen shows the saved result');

// 6. 관리자가 상세를 보는 사이 답변·증빙이 들어오면 반려와 승인 모두 저장되지 않고 새 내용이 나타난다
const changed = '클레임 내용이나 결정 상태가 달라졌습니다. 상세를 다시 확인해 주세요';
const undecided = async (count) => {
  const saved = await claimOf(admin, d);
  assert.equal(saved.status, 'SELLER_REPLIED');
  assert.equal(saved.goodsRefundWon, 0);
  assert.equal(saved.events.length, count);
  assert.equal(saved.events.some(({ action }) => ['APPROVED', 'REJECTED'].includes(action)), false);
};
await openAdmin(d);
assert.equal((await send(seller, `/seller/support/claims/${d}/replies`, { body: 'W29 관리자가 보지 못한 판매자 답변' })).status, 200);
assert.equal((await send(customer, `/customer/support/claims/${d}/evidence`, photo, { 'content-type': 'image/png' })).status, 200);
const seen = await text(detailBox);
assert.equal(seen.includes('보지 못한 판매자 답변') || seen.includes('image/webp'), false);
await decide('reject', 'W29 처음 본 내용으로 반려');
await inside(detailBox, changed);
await inside(detailBox, 'W29 관리자가 보지 못한 판매자 답변');
await inside(detailBox, 'image/webp');
await undecided(3);
await shot('unseen-reject-refused');
await openAdmin(d);
assert.equal((await send(seller, `/seller/support/claims/${d}/replies`, { body: 'W29 승인 직전 도착한 답변' })).status, 200);
await decide('approve', 'W29 처음 본 내용으로 승인');
await inside(detailBox, changed);
await inside(detailBox, 'W29 승인 직전 도착한 답변');
await undecided(4);
await shot('unseen-approve-refused');
// 새 내용이 화면에 나타난 뒤에는 새로고침 없이 바로 결정할 수 있다
await decide('reject', 'W29 새 답변까지 확인 후 반려');
await visible('클레임을 반려했습니다');
assert.equal((await claimOf(admin, d)).decisionReason, 'W29 새 답변까지 확인 후 반려');
passes.push('neither rejection nor approval is saved over an unseen reply or evidence, and the re-read claim can be decided');

// 7. 승인은 저장됐지만 응답을 잃은 경우: 같은 사유 재시도로 환불이 한 번만 남는다
const created = await send(customer, '/customer/support/claims', { orderId: m.orderId,
  shipmentOrderId: (await claimOf(admin, a)).shipmentOrderId, optionId: m.optionId,
  kind: 'RETURN', reasonCode: 'change_of_mind', reason: 'W29 응답 유실 확인용', quantity: 1 });
assert.equal(created.status, 200);
const e = (await created.json()).id;
await openAdmin(e);
await page.evaluate(() => {
  const original = window.fetch;
  window.w29Keys = [];
  window.fetch = async (url, init) => {
    const response = await original(url, init);
    if (!String(url).endsWith('/decision')) return response;
    window.w29Keys.push(init.headers['idempotency-key']);
    if (window.w29Keys.length === 1) throw new TypeError('response lost');
    return response;
  };
});
await decide('approve', 'W29 응답 유실 승인');
await visible('처리 결과를 확인하지 못했습니다. 같은 사유로 다시 시도해 주세요');
const kept = await page.evaluate(() => document.querySelector('#claim-approve-reason').value);
assert.equal(kept, 'W29 응답 유실 승인');
await submitForm('#claim-approve-reason');
await visible('최종 결정과 모의 환불 결과를 반영했습니다');
await inside(detailBox, '환불 완료');
const keys = await page.evaluate(() => window.w29Keys);
assert.equal(keys.length, 2);
assert.equal(keys[0], keys[1]);
const final = await claimOf(admin, e);
assert.equal(final.goodsRefundWon, 23000);
assert.equal(final.events.filter(({ action }) => action === 'APPROVED').length, 1);
await shot('admin-lost-response-recovered');
passes.push('retry after a lost approval response keeps one decision and one refund');

// 8. 승인된 전체 수량 뒤에는 추가 접수가 막힌다
await login('customer');
await openCustomerOrder();
await inside('section[aria-labelledby="customer-claims-title"]', '환불 완료');
assert.equal(await page.evaluate((id) => Boolean(document.querySelector(id)), `#claim-reason-${m.optionId}`), false);
passes.push('customer sees refunded claims and cannot claim beyond the shipped quantity');

await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
  `${api}/auth/logout`);
await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W29', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W29_BROWSER_PASS=${passes.length} ${JSON.stringify(observations)}`);
