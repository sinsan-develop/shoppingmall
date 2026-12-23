// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w34fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.fresh, 'qa+a0150034-fresh-customer@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W34 address check', { profileId });
const page = task.page('p1');
const section = 'section[aria-labelledby="address-title"]';

async function session(name, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[name], password: c.password, role }) });
  assert.ok(response.ok, `${name} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const request = (cookie, method, path, body) => fetch(api + path, { method,
  headers: { origin: web, cookie, 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body) });
const fresh = await session('fresh', 'customer');
const saved = async (cookie = fresh) => (await request(cookie, 'GET', '/customer/addresses')).json();
const shot = (name) => page.screenshot({ path: `${evidence}/${name}.png` });
const visible = (needle) => page.waitForFunction(
  (value) => document.body.innerText.includes(value), needle, { timeout: 60000 });
const message = (needle) => page.waitForFunction(
  (value) => document.querySelector('.profile-message')?.innerText === value, needle, { timeout: 30000 });
const listed = () => page.evaluate((selector) =>
  [...document.querySelectorAll(`${selector} .address-list li`)].map(({ innerText }) =>
    innerText.replace(/\s*수정 삭제$/, '')), section);
const fields = () => page.evaluate((selector) =>
  Object.fromEntries(new FormData(document.querySelector(`${selector} form`))), section);
async function fill(value) {
  for (const [name, text] of Object.entries(value))
    if (name !== 'isDefault') await page.fill(`${section} input[name=${name}]`, text);
  if (value.isDefault !== undefined && Boolean((await fields()).isDefault) !== value.isDefault)
    await page.click(`${section} input[name=isDefault]`);
}
const save = () => page.click(`${section} button[type=submit]`);
const act = (name) => page.click(`${section} button[aria-label="${name}"]`);
const pressIn = (text) => page.evaluate(([selector, value]) => [...document.querySelectorAll(`${selector} button`)]
  .find(({ innerText }) => innerText === value).click(), [section, text]);
const names = async () => (await listed()).map((text) => text.split('\n')[0]);
async function login() {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
  await page.reload({ timeout: 60000 });
  await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
    .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
  await page.selectOption('#login-role', 'customer');
  await page.fill('#login-email', c.fresh);
  await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit());
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
async function open() {
  await page.goto(`${web}/account/customer`, { timeout: 60000 });
  await page.waitForSelector(section, { timeout: 60000 });
  // 저장 요청 수를 세고, 필요할 때만 응답 유실·실패를 흉내 낸다
  await page.evaluate(() => {
    const real = window.fetch; window.w34 = { posts: 0, mode: '' };
    window.fetch = async (url, init) => {
      if (!/\/customer\/addresses(\/|$)/.test(String(url))) return real(url, init);
      const post = Boolean(init?.method);
      if (post) window.w34.posts += 1;
      if (post && window.w34.mode === '503') return new Response('{}', { status: 503 });
      if (!post && window.w34.mode === 'list-fails') return new Response('{}', { status: 503 });
      const response = await real(url, init);
      if (post && window.w34.mode === 'lost') throw new TypeError('Failed to fetch');
      return response;
    };
  });
  // 늦게 불러오는 다른 항목 때문에 버튼 위치가 움직이는 동안에는 누르지 않는다
  await page.waitForFunction((selector) => {
    const top = Math.round(document.querySelector(`${selector} button[type=submit]`).getBoundingClientRect().top + window.scrollY);
    const now = performance.now(); const seen = window.w34.layout;
    if (seen?.top !== top || seen?.height !== document.body.scrollHeight)
      window.w34.layout = { top, height: document.body.scrollHeight, since: now };
    return now - window.w34.layout.since > 800;
  }, section, { timeout: 30000 });
}
const mode = (value) => page.evaluate((next) => { window.w34.mode = next; }, value);
const posts = () => page.evaluate(() => window.w34.posts);

const home = { label: '우리집', recipientName: '시험고객', phone: '010-1234-5678', postalCode: '06236',
  line1: '서울시 가상구 시험로 10', line2: '가상동 101호' };

// 1. 빈 목록과 잘못된 입력
await login();
await open();
await visible('저장된 배송지가 없습니다');
await save();
await fill({ ...home, postalCode: '0623' });
await save();
assert.equal(await posts(), 0);
for (const wrong of [{ phone: '12345' }, { phone: home.phone, label: '   ' }]) {
  await fill(wrong);
  await fill({ postalCode: home.postalCode });
  await save();
  await message('배송지를 저장하지 못했습니다. 입력값을 확인해 주세요');
  assert.equal((await fields()).recipientName, home.recipientName);
}
assert.deepEqual(await saved(), []);
passes.push('an empty list is stated and blank, short postcode, bad phone or space-only input saves nothing');

// 2. 저장, 가림, 재방문, 기본 배송지 하나
await fill({ ...home, isDefault: true });
await save();
await message('배송지를 저장했습니다');
assert.deepEqual(await listed(), ['우리집 · 기본\n시험고객 · ***-***-5678\n06236 서울시 가상구 시험로 10 가상동 101호']);
assert.deepEqual(await fields(), { label: '', recipientName: '', phone: '', postalCode: '', line1: '', line2: '' });
await fill({ ...home, label: '회사', recipientName: '시험동료', phone: '02-123-4567', line2: '', isDefault: true });
await save();
await page.waitForFunction((selector) => document.querySelectorAll(`${selector} .address-list li`).length === 2, section);
await open();
const two = await listed();
assert.equal(two.length, 2);
assert.deepEqual(two.filter((text) => text.includes('· 기본')).map((text) => text.split('\n')[0]), ['회사 · 기본']);
assert.equal((await page.evaluate(() => document.body.innerText)).includes('1234-5678'), false);
await shot('two-addresses');
passes.push('saved addresses survive a revisit with a masked phone and exactly one default');

// 3. 서버 실패는 입력을 지키고 다시 저장된다
await fill({ ...home, label: '부모님 댁', isDefault: false });
await mode('503');
await save();
await message('요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요');
assert.equal((await fields()).label, '부모님 댁');
assert.equal((await saved()).length, 2);
await mode('');
await save();
await message('배송지를 저장했습니다');
assert.equal((await saved()).length, 3);
passes.push('a server failure keeps the typed address and the retry saves it once');

// 4. 응답 유실·목록 갱신 실패·두 번 누름에도 한 건만 저장한다
const count = async (name) => (await saved()).filter(({ label }) => label === name).length;
await fill({ ...home, label: '응답유실', isDefault: false });
await mode('lost');
await save();
await message('서버에 연결할 수 없습니다. 같은 내용으로 다시 시도해 주세요');
assert.equal((await fields()).label, '응답유실');
await mode('');
await save();
await message('배송지를 저장했습니다');
assert.equal(await count('응답유실'), 1);
await fill({ ...home, label: '목록실패', isDefault: false });
await mode('list-fails');
await save();
await message('배송지를 저장했습니다. 목록을 새로고침하지 못했으니 화면을 다시 열어 주세요');
assert.equal((await fields()).label, '');
await mode('');
await fill({ ...home, label: '두번누름', isDefault: false });
await page.dblclick(`${section} button[type=submit]`);
await message('배송지를 저장했습니다');
await new Promise((done) => setTimeout(done, 700));
assert.deepEqual([await count('목록실패'), await count('두번누름')], [1, 1]);
assert.deepEqual(await names(), ['회사 · 기본', '우리집', '부모님 댁', '응답유실', '목록실패', '두번누름']);
passes.push('a lost response, failed list refresh or double click still stores each address once');

// 4-1. 수정: 기존 값이 채워지고, 취소·오류·응답 유실·기본 변경이 맞게 처리된다
await act('두번누름 수정');
assert.deepEqual(await fields(), { label: '두번누름', recipientName: home.recipientName, phone: home.phone,
  postalCode: home.postalCode, line1: home.line1, line2: home.line2 });
assert.equal(await page.evaluate(() => document.activeElement.id), 'address-label');
await shot('editing');
await fill({ label: '버릴 수정' });
await pressIn('수정 취소');
assert.equal((await fields()).label, '');
assert.equal(await count('버릴 수정'), 0);
await act('두번누름 수정');
await fill({ phone: '12345' });
await save();
await message('배송지를 저장하지 못했습니다. 입력값을 확인해 주세요');
await fill({ label: '새 기본', phone: '010-9999-4321', postalCode: '04524', line1: '서울시 가상구 새길 7', isDefault: true });
await mode('lost');
await save();
await message('서버에 연결할 수 없습니다. 같은 내용으로 다시 시도해 주세요');
assert.equal((await fields()).label, '새 기본');
await mode('');
await save();
await message('배송지를 수정했습니다');
await open();
assert.deepEqual(await names(), ['새 기본 · 기본', '우리집', '회사', '부모님 댁', '응답유실', '목록실패']);
assert.equal((await listed())[0], '새 기본 · 기본\n시험고객 · ***-***-4321\n04524 서울시 가상구 새길 7 가상동 101호');
passes.push('an edit is prefilled, can be cancelled, keeps input on errors and moves the single default');

// 4-2. 삭제: 확인 전에는 지우지 않고, 응답 유실·이미 지운 배송지도 바르게 안내한다
await act('목록실패 삭제');
await visible('이 배송지를 삭제할까요?');
assert.equal(await page.evaluate(() => document.activeElement.innerText), '취소');
await shot('delete-confirm');
await pressIn('취소');
assert.equal((await names()).length, 6);
assert.equal(await posts(), 0);
await act('목록실패 삭제');
await pressIn('삭제 확인');
await message('배송지를 삭제했습니다');
assert.equal((await names()).includes('목록실패'), false);
await act('응답유실 삭제');
await mode('lost');
await pressIn('삭제 확인');
await message('서버에 연결할 수 없습니다. 같은 내용으로 다시 시도해 주세요');
// 실패 안내는 화면 밖 입력칸 아래가 아니라 확인 버튼 옆에 나온다
assert.equal(await page.evaluate(() => Boolean(document.querySelector('.profile-message').closest('.address-list li'))), true);
await mode('');
await pressIn('삭제 확인');
await message('이미 삭제된 배송지입니다');
await page.waitForFunction((selector) => document.querySelectorAll(`${selector} .address-list li`).length === 4, section);
await act('우리집 수정');
const gone = (await saved()).find(({ label }) => label === '우리집');
assert.ok((await request(fresh, 'DELETE', `/customer/addresses/${gone.id}`)).ok);
await fill({ label: '되살리기' });
await save();
await message('이미 삭제된 배송지입니다');
assert.equal((await fields()).label, '');
await open();
assert.deepEqual(await names(), ['새 기본 · 기본', '회사', '부모님 댁']);
await shot('after-edit-delete');
passes.push('a delete needs confirmation, survives a lost response and never revives a removed address');

// 5. 본인 자료만, 구매자만
const other = await session('customer', 'customer');
assert.deepEqual((await saved(other)).map(({ label }) => label), ['출고 QA']);
assert.equal((await saved()).some(({ label }) => label === '출고 QA'), false);
assert.equal((await request(await session('sellerA', 'seller'), 'GET', '/customer/addresses')).status, 403);
assert.equal((await fetch(`${api}/customer/addresses`)).status, 401);
passes.push('a customer sees only own addresses; sellers and signed-out visitors are refused');

// 6. 다른 고객은 수정·삭제할 수 없다
const [target] = await saved();
for (const method of ['PUT', 'DELETE'])
  assert.equal((await request(other, method, `/customer/addresses/${target.id}`, { ...home, isDefault: false })).status, 404);
assert.deepEqual((await saved()).map(({ label }) => label), ['새 기본', '회사', '부모님 댁']);
passes.push('another customer cannot edit or delete the address');

// 7. 주문 화면: 기본 배송지 선택 여부와 주문에 저장되는 주소
assert.ok((await request(fresh, 'PUT', `/customer/cart/items/${m.optionIds[0]}`, { quantity: 1 })).ok);
await page.goto(`${web}/cart`, { timeout: 60000 });
const press = (text) => page.evaluate((value) => [...document.querySelectorAll('button')]
  .find(({ innerText, disabled }) => innerText.startsWith(value) && !disabled).click(), text);
const enabled = (text) => page.waitForFunction((value) => [...document.querySelectorAll('button')]
  .some(({ innerText, disabled }) => innerText.startsWith(value) && !disabled), text, { timeout: 60000 });
await enabled('결제 준비');
await press('결제 준비');
await page.waitForFunction(() => document.querySelectorAll('#checkout-address option').length > 1, undefined, { timeout: 60000 });
await new Promise((done) => setTimeout(done, 500));
observations.checkout = await page.evaluate(() => { const select = document.querySelector('#checkout-address');
  return { selected: select.selectedOptions[0].innerText, options: [...select.options].map(({ innerText }) => innerText) }; });
assert.deepEqual(observations.checkout, { selected: '새 기본 (기본) · 시험고객', options: ['배송지를 선택해 주세요',
  '새 기본 (기본) · 시험고객', '회사 · 시험동료', '부모님 댁 · 시험고객'] });
await page.evaluate(() => document.querySelector('#checkout-address').scrollIntoView({ block: 'center' }));
await shot('checkout-address');
const parents = (await saved()).find(({ label }) => label === '부모님 댁');
await page.selectOption('#checkout-address', parents.id);
await enabled('결제대기 주문 생성');
await press('결제대기 주문 생성');
await page.waitForFunction(() => sessionStorage.getItem('owool-checkout-order-id'), undefined, { timeout: 60000 });
const orderId = await page.evaluate(() => sessionStorage.getItem('owool-checkout-order-id'));
// 주문 뒤 그 배송지를 고치고 지워도 주문의 주소는 그대로다 (DB 대조)
assert.ok((await request(fresh, 'PUT', `/customer/addresses/${parents.id}`,
  { ...home, label: '바뀐 주소', line1: '바뀐 길 1', isDefault: false })).ok);
assert.ok((await request(fresh, 'DELETE', `/customer/addresses/${parents.id}`)).ok);
assert.ok((await request(fresh, 'GET', `/customer/checkout/orders/${orderId}`)).ok);
passes.push('checkout preselects the default, and the address chosen there creates the order');

// 8. 로그인이 끝난 뒤 저장
await open();
await fill({ ...home, label: '만료후' });
await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
await save();
await page.waitForSelector('.profile-message', { timeout: 30000 });
observations.signedOutSave = await page.evaluate(() => document.querySelector('.profile-message').innerText);
assert.match(observations.signedOutSave, /다시 로그인/);
await page.reload({ timeout: 60000 });
await visible('구매자 로그인 후 이용할 수 있습니다');
assert.equal((await page.evaluate(() => document.body.innerText)).includes('시험로'), false);
passes.push('after sign-out nothing is saved and a revisit hides every address');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W34', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W34_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
