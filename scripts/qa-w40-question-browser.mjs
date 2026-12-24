// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w40fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150040-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W40 question check', { profileId });
const page = task.page('p1');
const section = 'section[aria-labelledby="product-questions-title"]';
const product = m.productIds[0];
const asked = '보관은 <b>냉장</b>인가요?\n며칠 안에 먹어야 하나요?';

async function session(name, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[name], password: c.password, role }) });
  assert.ok(response.ok, `${name} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const [customer, fresh, sellerB] = await Promise.all([session('customer', 'customer'),
  session('fresh', 'customer'), session('sellerB', 'seller')]);
const get = async (path, cookie) => {
  const response = await fetch(`${api}${path}`, { headers: { connection: 'close', ...(cookie ? { cookie } : {}) } });
  return { status: response.status, body: await response.json().catch(() => null) };
};
const mine = async (cookie = customer) => (await get('/customer/support/questions', cookie)).body.items;
const ask = async (cookie, body, { key = randomUUID(), origin = web } = {}) => (await fetch(`${api}/customer/support/questions`,
  { method: 'POST', headers: { 'content-type': 'application/json', origin, 'idempotency-key': key, connection: 'close',
    ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })).status;

const logout = () => page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
async function login(name, role) {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await logout();
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', role);
  await page.fill('#login-email', c[name]);
  await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit());
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
async function open(id = product) {
  await page.goto(`${web}/products/${id}`, { timeout: 60000 });
  await page.waitForFunction((selector) => {
    const shown = document.querySelector(selector);
    return shown && !shown.innerText.includes('불러오는 중');
  }, section, { timeout: 60000 });
  await page.evaluate(() => {
    const real = window.fetch; window.w40 = { posts: 0, mode: '' };
    window.fetch = async (url, init) => {
      if (!String(url).endsWith('/customer/support/questions') || init?.method !== 'POST') return real(url, init);
      window.w40.posts += 1;
      if (window.w40.mode === '503') return new Response('{}', { status: 503 });
      const response = await real(url, init);
      if (window.w40.mode === 'lost') throw new TypeError('Failed to fetch');
      return response;
    };
  });
}
const mode = (value) => page.evaluate((next) => { window.w40.mode = next; }, value);
const posts = () => page.evaluate(() => window.w40.posts);
const field = () => page.evaluate(() => document.querySelector('#product-question-text').value);
const submit = () => page.evaluate((selector) => document.querySelector(`${selector} form`).requestSubmit(), section);
const message = (needle) => page.waitForFunction(([selector, value]) =>
  document.querySelector(`${selector} > p[role="status"]`)?.innerText.includes(value), [section, needle], { timeout: 30000 });
const shot = async (name, selector = section) => {
  await page.evaluate((value) => document.querySelector(value).scrollIntoView({ block: 'center' }), selector);
  await page.screenshot({ path: `${evidence}/${name}.png` });
};
// 내 쇼핑의 내 문의
const mineSection = 'section[aria-labelledby="my-questions-title"]';
const mineText = () => page.evaluate((selector) => document.querySelector(selector).innerText, mineSection);
const listed = () => page.waitForFunction((selector) => {
  const button = [...document.querySelectorAll(`${selector} button`)].find((entry) => entry.innerText === '문의 새로고침');
  return button && !button.disabled;
}, mineSection, { timeout: 60000 });
const rows = () => page.evaluate((selector) => [...document.querySelectorAll(`${selector} ul button`)].map(({ innerText }) => innerText), mineSection);
const press = (label) => page.evaluate(([selector, value]) => [...document.querySelectorAll(`${selector} button`)]
  .find((entry) => entry.innerText.includes(value)).click(), [mineSection, label]);
const shows = (value) => page.waitForFunction(([selector, needle]) =>
  document.querySelector(selector).innerText.includes(needle), [mineSection, value], { timeout: 30000 });
async function openMine() {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await page.waitForSelector(mineSection, { timeout: 60000 });
  await listed();
  await page.evaluate(() => {
    const real = window.fetch; window.w40 = { mode: '', limit: '' };
    window.fetch = async (url, init) => {
      const target = String(url);
      if (!target.includes('/customer/support/questions')) return real(url, init);
      if (window.w40.mode === '503') return new Response('{}', { status: 503 });
      if (window.w40.mode === 'lost') throw new TypeError('Failed to fetch');
      if (window.w40.limit && !/questions\/./.test(target)) return real(`${target}${target.includes('?') ? '&' : '?'}limit=${window.w40.limit}`, init);
      return real(url, init);
    };
  });
}
const publicText = () => page.evaluate((selector) => document.querySelector(selector).innerText, section);

// 1. 로그인하지 않은 방문자: 안내가 나오고 쓴 내용은 남는다
await page.goto(`${web}/login`, { timeout: 60000 });
await logout();
await open();
await page.fill('#product-question-text', asked);
await submit();
await message('로그인 후 문의를 등록할 수 있습니다');
assert.equal(await field(), asked);
assert.equal(await page.evaluate((selector) => document.querySelector(`${selector} a[href="/login"]`).target, section), '_blank');
await shot('signed-out');
passes.push('a signed-out visitor is told to sign in and keeps the text, with a sign-in link in a new window');

// 2. 빈칸·실패·응답 유실·연속 누름에도 한 건만 접수된다
await login('customer', 'customer');
await open();
await page.fill('#product-question-text', '   ');
await submit();
await new Promise((done) => { setTimeout(done, 300); });
assert.equal(await posts(), 0);
await message('문의 내용을 입력해 주세요');
assert.equal(await page.evaluate(() => document.activeElement.id), 'product-question-text');
await page.fill('#product-question-text', asked);
await mode('503');
await submit();
await message('접수 결과를 확인하지 못했습니다');
assert.equal(await field(), asked);
await mode('lost');
await submit();
await page.waitForFunction(() => window.w40.posts === 2 && !document.querySelector('#product-question-text').form.querySelector('button').disabled, undefined, { timeout: 30000 });
await message('접수 결과를 확인하지 못했습니다');
assert.equal((await mine()).length, 1);
await mode('');
await page.evaluate((selector) => { const form = document.querySelector(`${selector} form`); form.requestSubmit(); form.requestSubmit(); }, section);
await message('문의를 접수했습니다');
assert.equal(await field(), '');
assert.equal(await page.evaluate((selector) => document.querySelector(`${selector} > p[role="status"] a`).getAttribute('href'), section), '/account/customer');
let items = await mine();
assert.deepEqual(items.map(({ body, status }) => [body, status]), [[asked, 'OPEN']]);
await shot('accepted');
passes.push('blank, failed, lost and doubled submissions leave exactly one question');

// 3. 접수한 문의는 아직 공개되지 않고, 고객이 어디서 볼 수 있는지 확인한다
await open();
assert.match(await publicText(), /공개된 문의가 없습니다/);
await openMine();
assert.equal((await rows()).length, 1);
assert.match((await rows())[0], /답변 대기/);
await press('보관은');
await shows('아직 답변이 없습니다');
assert.equal(await page.evaluate(() => document.activeElement.innerText), '문의 상세');
assert.ok((await mineText()).includes('<b>냉장</b>'));
assert.equal(await page.evaluate((selector) => document.querySelector(`${selector} a[href^="/products/"]`).getAttribute('href'), mineSection), `/products/${product}`);
assert.match(await mineText(), /문의한 상품 .*고추/);
await shot('mine-waiting', mineSection);
passes.push('the accepted question is found in my shopping as waiting, with its product');

// 4. 판매자가 화면에서 답변하면 고객 본인 자료에는 보이고 상품 화면에는 아직 안 보인다
await login('sellerA', 'seller');
await page.goto(`${web}/account/seller/support`, { timeout: 60000 });
await page.waitForSelector('section[aria-labelledby="seller-question-list-title"] li button', { timeout: 60000 });
await page.click('section[aria-labelledby="seller-question-list-title"] li button');
await page.waitForSelector('#seller-question-reply', { timeout: 30000 });
await page.fill('#seller-question-reply', '냉장 보관하고 7일 안에 드세요');
await page.evaluate(() => document.querySelector('#seller-question-reply').form.requestSubmit());
await page.waitForFunction(() => document.body.innerText.includes('답변을 저장했습니다'), undefined, { timeout: 30000 });
const id = items[0].id;
let detail = (await get(`/customer/support/questions/${id}`, customer)).body;
assert.deepEqual([detail.status, detail.messages.map(({ body }) => body)], ['ANSWERED', ['냉장 보관하고 7일 안에 드세요']]);
assert.deepEqual((await get(`/catalog/products/${product}/questions`)).body, []);
await login('customer', 'customer');
await openMine();
await press('보관은');
await shows('냉장 보관하고 7일 안에 드세요');
observations.answered = await mineText();
assert.match(observations.answered, /답변 완료/);
assert.doesNotMatch(observations.answered, /상품 화면에 공개된 답변|ANSWERED|SUBMITTED|답변 대기|Invalid Date/);
await shot('mine-answered', mineSection);
passes.push('a seller reply reaches my questions before publishing while the product page stays private');

// 5. 관리자가 화면에서 공개하면 비로그인 방문자에게도 질문과 답변만 보인다
await login('admin', 'admin');
await page.goto(`${web}/account/admin/support/questions`, { timeout: 60000 });
await page.waitForSelector('section[aria-labelledby="admin-question-list-title"] li button', { timeout: 60000 });
await page.click('section[aria-labelledby="admin-question-list-title"] li button');
await page.waitForSelector('section[aria-labelledby="admin-question-detail-title"] li button', { timeout: 30000 });
await page.click('section[aria-labelledby="admin-question-detail-title"] li button');
await page.waitForFunction(() => document.body.innerText.includes('상품 Q&A에 공개했습니다'), undefined, { timeout: 30000 });
await logout();
await open();
observations.public = await publicText();
for (const text of ['<b>냉장</b>', '냉장 보관하고 7일 안에 드세요']) assert.ok(observations.public.includes(text), text);
assert.doesNotMatch(observations.public, /qa\+|example\.invalid|PUBLISHED/);
await shot('published');
await open(m.productIds[1]);
assert.match(await publicText(), /공개된 문의가 없습니다/);
passes.push('publishing shows only the question and answer to visitors, on that product alone');

// 6. 권한과 입력 경계
assert.deepEqual([(await get(`/customer/support/questions/${id}`, fresh)).status, (await mine(fresh)).length], [404, 0]);
assert.deepEqual([(await get('/customer/support/questions')).status, (await get('/customer/support/questions', sellerB)).status,
  (await get(`/seller/support/questions/${id}`, sellerB)).status], [401, 403, 404]);
assert.deepEqual([await ask(undefined, { productId: product, text: '가' }), await ask(sellerB, { productId: product, text: '가' }),
  await ask(customer, { productId: product, text: '가' }, { origin: 'https://untrusted.invalid' }),
  await ask(customer, { productId: randomUUID(), text: '가' }), await ask(customer, { productId: product, text: '가'.repeat(2001) })],
[401, 403, 403, 404, 400]);
const key = randomUUID();
assert.deepEqual([await ask(fresh, { productId: product, text: '가'.repeat(2000) }, { key }),
  await ask(fresh, { productId: product, text: '가'.repeat(2000) }, { key }), await ask(fresh, { productId: product, text: '다름' }, { key })], [200, 200, 409]);
assert.equal((await mine(fresh)).length, 1);
assert.equal((await mine()).length, 1);
passes.push('other customers, sellers and untrusted origins are refused; limits and retries hold');

// 7. 공개 표시, 이어 보기, 실패 안내, 좁은 화면, 다른 고객
assert.equal(await ask(customer, { productId: m.productIds[1], text: '두 번째 문의' }), 200);
await login('customer', 'customer');
await openMine();
assert.equal((await rows()).length, 2);
await page.evaluate(() => { window.w40.limit = '1'; });
await press('문의 새로고침');
await listed();
assert.equal((await rows()).length, 1);
await press('이전 문의 더 보기');
await listed();
observations.list = await rows();
assert.deepEqual([observations.list.length, observations.list[0].includes('두 번째 문의')], [2, true]);
await press('보관은');
await shows('상품 화면에 공개된 답변');
await page.evaluate(() => { window.w40.mode = '503'; });
await press('두 번째 문의');
await shows('잠시 후 다시 시도해 주세요');
await page.evaluate(() => { window.w40.mode = 'lost'; });
await press('문의 새로고침');
await shows('서버에 연결할 수 없습니다');
assert.doesNotMatch(await mineText(), /Failed to fetch|접수한 문의가 없습니다/);
await page.evaluate(() => { window.w40.mode = ''; window.w40.limit = ''; });
await press('문의 새로고침');
await listed();
assert.doesNotMatch(await mineText(), /불러오지 못했습니다|연결할 수 없습니다/);
await press('보관은');
await shows('상품 화면에 공개된 답변');
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 430, height: 900, deviceScaleFactor: 1, mobile: false });
observations.narrow = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
await shot('mine-narrow', mineSection);
await page.cdp('Emulation.clearDeviceMetricsOverride', {});
assert.ok(observations.narrow[0] <= observations.narrow[1], 'no sideways scroll at 430px');
passes.push('published answers are marked, paging and failures recover, and 430px fits');
await logout();
await press('보관은');
await shows('다시 로그인한 뒤');
await login('fresh', 'customer');
await openMine();
assert.deepEqual([(await rows()).length, (await mineText()).includes('냉장')], [1, false]);
passes.push('an ended session says so and another customer sees only their own question');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W40', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W40_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
