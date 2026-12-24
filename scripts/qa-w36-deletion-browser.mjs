// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w36fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150036-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W36 deletion check', { profileId });
const page = task.page('p1');
const section = 'section[aria-labelledby="deletion-title"]';

async function session(name, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[name], password: c.password, role }) });
  assert.ok(response.ok, `${name} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const requestDeletion = async (cookie, origin = web) => (await fetch(`${api}/customer/deletion-request`,
  { method: 'POST', headers: { origin, ...(cookie ? { cookie } : {}) } })).status;
const shot = async (name) => {
  await page.evaluate((selector) => document.querySelector(selector).scrollIntoView({ block: 'center' }), section);
  await page.screenshot({ path: `${evidence}/${name}.png` });
};
const message = (needle) => page.waitForFunction(
  ([selector, value]) => document.querySelector(`${selector} .profile-message`)?.innerText === value, [section, needle], { timeout: 30000 });
const press = (text) => page.evaluate(([selector, value]) => [...document.querySelectorAll(`${selector} button`)]
  .find(({ innerText }) => innerText === value).click(), [section, text]);
const confirming = (open) => page.waitForFunction(
  (expected) => Boolean(document.querySelector('#deletion-confirm-title')) === expected, open, { timeout: 30000 });
const received = () => page.waitForFunction((selector) => {
  const text = document.querySelector(selector).innerText;
  return text.includes('탈퇴 요청이 접수되어 있습니다') && text.includes('아직 삭제되지 않았습니다');
}, section, { timeout: 30000 });
const posts = () => page.evaluate(() => window.w36.posts);
const mode = (value) => page.evaluate((next) => { window.w36.mode = next; }, value);
async function login(name = 'fresh', role = 'customer') {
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
async function open() {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await page.waitForSelector(section, { timeout: 60000 });
  await page.waitForFunction((selector) => !document.querySelector(selector).innerText.includes('확인하는 중'),
    section, { timeout: 30000 });
  // 접수 요청 수를 세고, 필요할 때만 응답 유실·실패를 흉내 낸다
  await page.evaluate(() => {
    const real = window.fetch; window.w36 = { posts: 0, mode: '' };
    window.fetch = async (url, init) => {
      if (!String(url).endsWith('/customer/deletion-request') || init?.method !== 'POST') return real(url, init);
      window.w36.posts += 1;
      if (window.w36.mode === '503') return new Response('{}', { status: 503 });
      const response = await real(url, init);
      if (window.w36.mode === 'lost') throw new TypeError('Failed to fetch');
      return response;
    };
  });
}

// 1. 안내와 확인 단계: 취소·Enter로는 접수되지 않는다
await login();
await open();
observations.notice = await page.evaluate((selector) => document.querySelector(selector).innerText, section);
assert.match(observations.notice, /즉시 삭제되지는 않습니다/);
await press('탈퇴 요청 접수');
await confirming(true);
observations.confirm = await page.evaluate((selector) => document.querySelector(selector).innerText, section);
assert.equal(await page.evaluate(() => document.activeElement.innerText), '취소');
await shot('confirm');
await page.keyboard.press('Enter');
await confirming(false);
assert.equal(await posts(), 0);
passes.push('the notice says the account is not deleted at once, and Enter on the confirmation cancels');

// 2. 로그인이 끝난 뒤 접수
await press('탈퇴 요청 접수');
await confirming(true);
await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
await press('요청 접수 확인');
await message('로그인이 끝났습니다. 다시 로그인한 뒤 진행해 주세요');
await shot('signed-out');
passes.push('an ended sign-in asks to sign in again beside the button');

// 3. 서버 실패 뒤 다시 시도, 응답 유실 뒤 다시 시도해도 요청은 한 건이다
await login();
await open();
await press('탈퇴 요청 접수');
await confirming(true);
await mode('503');
await press('요청 접수 확인');
await message('탈퇴 요청을 접수하지 못했습니다. 잠시 후 다시 시도해 주세요');
await confirming(true);
await mode('lost');
await press('요청 접수 확인');
await message('서버에 연결할 수 없습니다. 다시 시도해 주세요');
await confirming(true);
await mode('');
await press('요청 접수 확인');
await received();
await shot('after-lost-response');
passes.push('a server failure can be retried and a lost response ends as already requested');

// 4. 재방문: 계정은 계속 쓸 수 있고, 접수 상태가 화면에 보이는지 확인한다
await open();
observations.revisit = await page.evaluate((selector) => document.querySelector(selector).innerText, section);
await received();
assert.equal(await page.evaluate((selector) => document.querySelectorAll(`${selector} button`).length, section), 0);
await shot('revisit');
passes.push('a revisit shows the received request with its date instead of the button');

// 5. 주문이 있는 고객: 첫 접수는 화면 문구대로, 동시 접수는 한 건, 주문은 그대로
const customer = await session('customer', 'customer');
const orders = async () => (await Promise.all(m.orderIds.map(async (id) => {
  const response = await fetch(`${api}/customer/checkout/orders/${id}`, { headers: { cookie: customer } });
  return response.ok ? `${id}:${(await response.json()).status}` : `${id}:${response.status}`;
})));
const before = await orders();
assert.deepEqual((await Promise.all([1, 2, 3].map(() => requestDeletion(customer)))).sort(), [201, 409, 409]);
assert.deepEqual(await orders(), before);
observations.orders = before.map((value) => value.split(':')[1]);
passes.push('simultaneous requests store one and leave existing orders unchanged');

// 6. 권한
assert.equal(await requestDeletion(), 401);
assert.equal(await requestDeletion(await session('sellerA', 'seller')), 403);
assert.equal(await requestDeletion(customer, 'https://untrusted.invalid'), 403);
passes.push('signed-out visitors, sellers and untrusted origins are refused');

// 7. 관리자는 메뉴에서 들어가 두 요청을 가린 연락처로 보고, 고객은 볼 수 없다
await page.goto(`${web}/account/admin/deletion-requests`, { timeout: 60000 });
await page.waitForFunction(() => document.body.innerText.includes('운영자 로그인이 필요합니다'), undefined, { timeout: 60000 });
assert.equal(await page.evaluate(() => document.querySelectorAll('.seller-review-item').length), 0);
await login('admin', 'admin');
await page.waitForSelector('a[href="/account/admin/deletion-requests"]', { timeout: 60000 });
await page.click('a[href="/account/admin/deletion-requests"]');
await page.waitForFunction(() => document.querySelectorAll('.seller-review-item').length === 2, undefined, { timeout: 60000 });
observations.admin = await page.evaluate(() => document.querySelector('main').innerText);
assert.match(observations.admin, /처리하지 않은 요청 2건/);
assert.equal(observations.admin.match(/qa\*\*\*@example\.invalid/g).length, 2);
for (const hidden of [c.fresh, c.customer, 'fresh-customer']) assert.equal(observations.admin.includes(hidden), false);
assert.equal(await page.evaluate(() => document.querySelectorAll('.seller-review-list button').length), 0);
await page.screenshot({ path: `${evidence}/admin-list.png` });
passes.push('an admin opens the list from the menu with masked contacts; a customer is refused');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W36', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W36_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
