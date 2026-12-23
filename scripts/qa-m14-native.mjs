// 시험 전용: 전용 에뮬레이터(emulator-5580)의 개발 앱을 adb로 실제 조작한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = process.env.QA_M14_ROOT ?? 'D:/tmp/shoppingmall-m13fix-20261224';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.ok(c.other.startsWith('qa+a0150113-'));

const passes = [];
const seen = {};
const adb = (...args) => execFileSync(adbPath, ['-s', device, ...args], { maxBuffer: 32e6 });
const shell = (...args) => adb('shell', ...args).toString('utf8');
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const proxy = async (mode, path) => (await request(`http://127.0.0.1:9095/__qa${mode === undefined ? '' : `?mode=${mode}${path ? `&path=${encodeURIComponent(path)}` : ''}`}`)).json();
const unescape = (value) => value.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function dump() {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty').toString('utf8');
    if (!xml.includes('<hierarchy')) continue;
    // 개발 빌드에만 뜨는 경고 띠가 화면 아래를 덮으므로 먼저 닫는다.
    if (xml.includes('Open debugger to view')) { shell('input', 'tap', '996', '2209'); shell('sleep', '1'); continue; }
    return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, raw]) => {
      const attributes = Object.fromEntries([...raw.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, unescape(value)]));
      const [left, top, right, bottom] = attributes.bounds.match(/-?\d+/g).map(Number);
      return { text: attributes.text, label: attributes['content-desc'], type: attributes.class, enabled: attributes.enabled === 'true', checked: attributes.checked === 'true',
        owner: attributes.package, scrolls: attributes.scrollable === 'true', left, top, right, bottom };
    }).filter(({ right, left, bottom, top }) => right > left && bottom > top);
  }
  throw new Error('ui dump unavailable');
}
const says = (nodes, part) => nodes.some(({ text, label }) => text.includes(part) || label.includes(part));
async function until(check, what, limit = 25000) {
  const end = Date.now() + limit;
  for (;;) {
    const nodes = dump();
    const found = check(nodes);
    if (found) return found === true ? nodes : found;
    if (Date.now() > end) { shot('timeout'); throw new Error(`timeout: ${what}\n${nodes.map(({ text, label }) => text || label).filter(Boolean).join(' | ')}`); }
    await wait(300);
  }
}
const idle = () => until((nodes) => !nodes.some(({ label }) => label === '처리 중'), 'idle');
const shot = (name) => writeFileSync(`${evidence}/m14fix-${name}.png`, adb('exec-out', 'screencap', '-p'));
const swipe = (from, to) => shell('input', 'swipe', '540', String(from), '540', String(to), '350');
const isButton = (label) => (node) => node.label === label && node.type !== 'android.widget.EditText';
const isField = (label) => (node) => node.label === label && node.type === 'android.widget.EditText';
/** 화면에 온전히 보일 때까지 아래로(못 찾으면 위로) 넘긴다. */
async function find(match, what, { missing = false, nth = 0 } = {}) {
  for (const [from, to] of [[1900, 1000], [1000, 1900]]) {
    let before = ''; let still = 0;
    for (let step = 0; step < 16; step += 1) {
      const nodes = dump();
      const node = nodes.filter(match)[nth];
      if (node && node.bottom - node.top > 30 && node.bottom < 2340) return node;
      // 한 화면에 다 들어오면 넘길 것이 없다
      if (!node && nodes.some(({ owner }) => owner === app) && !nodes.some(({ scrolls }) => scrolls)) break;
      const now = JSON.stringify(nodes);
      // 바쁜 PC에서는 넘기기가 한 번 무시될 수 있어, 두 번 연속 그대로일 때 끝으로 본다
      still = now === before ? still + 1 : 0; if (still === 2) break;
      before = now; swipe(from, to); await wait(500);
    }
  }
  if (missing) return undefined;
  shot('not-found'); throw new Error(`not found: ${what}`);
}
const tap = (node) => shell('input', 'tap', String((node.left + node.right) >> 1), String((node.top + node.bottom) >> 1));
async function press(label) {
  await idle();
  const node = await find(isButton(label), label);
  assert.ok(node.enabled, `${label} is enabled`);
  tap(node); await wait(400); await idle();
}
// 다음 단계가 화면 전체를 쓰도록 입력 뒤에는 자판을 닫는다. 자판이 열린 화면은 keyboard 단계에서 따로 본다.
async function hideKeyboard() {
  if (!shell('dumpsys', 'input_method').includes('mInputShown=true')) return;
  shell('input', 'keyevent', 'KEYCODE_BACK'); await wait(500);
}
async function type(label, value, nth = 0, retries = 3) {
  const node = await find(isField(label), label, { nth });
  tap(node); await wait(250);
  shell('input', 'keyevent', 'KEYCODE_MOVE_END');
  if (node.text) { shell('input', 'keyevent', ...Array(node.text.length + 1).fill('KEYCODE_DEL')); await wait(node.text.length * 40); }
  // 바쁜 PC에서는 글자가 늦게 들어온다. 나눠 넣고, 들어온 것을 본 뒤에 이어 간다.
  for (let at = 0; at < value.length; at += 16) {
    shell('input', 'text', `'${value.slice(at, at + 16).replace(/ /g, '%s')}'`);
    const wantedLength = Math.min(at + 16, value.length);
    // 느린 에뮬레이터는 한 글자를 두 번 넣기도 한다. 그때는 지우고 처음부터 다시 넣는다.
    const arrived = await until((nodes) => nodes.some((now) => isField(label)(now) && now.text.length === wantedLength), `${label} typed`, 8000)
      .catch((error) => { if (!retries) throw error; });
    if (!arrived) { console.log(`retype ${label}`); await hideKeyboard(); await type(label, value, nth, retries - 1); return; }
  }
  await hideKeyboard();
  // 비밀번호는 가려져 나오므로 길이만 본다
  const typed = (await find(isField(label), label, { nth })).text;
  if (label !== '비밀번호' && typed !== value) console.log(`typed ${JSON.stringify(typed)}, wanted ${JSON.stringify(value)}`);
  assert.ok(label === '비밀번호' ? typed.length === value.length : typed === value, `${label} typed as intended`);
}
const enabled = async (label) => (await find(isButton(label), label)).enabled;
/** 화면 전체를 넘기며 보이는 글자를 모은다. */
async function readAll() {
  const first = dump(); if (!first.some(({ scrolls }) => scrolls)) return [...new Set(first.map(({ text }) => text).filter(Boolean))].join('\n');
  for (let step = 0; step < 14; step += 1) { const now = JSON.stringify(dump()); swipe(800, 2100); await wait(400); if (JSON.stringify(dump()) === now) break; }
  const all = new Set(); let before = ''; let still = 0;
  for (let step = 0; step < 18; step += 1) {
    const nodes = dump(); nodes.forEach(({ text }) => { if (text) all.add(text); });
    const now = JSON.stringify(nodes); still = now === before ? still + 1 : 0; if (still === 2) break;
    before = now; swipe(1900, 1100); await wait(450);
  }
  return [...all].join('\n');
}
async function signIn() {
  await press('로그인');
  await type('이메일', c.other);
  await type('비밀번호', c.password);
  // 바쁜 PC에서는 DB 연결이 1초 안에 안 되어 서버가 503을 줄 수 있다. 그때만 다시 누른다.
  for (let left = 4; ; left -= 1) {
    tap(await until((nodes) => nodes.filter(isButton('구매자 로그인'))[0], 'login button')); await wait(800);
    const nodes = await until((now) => (now.some(isButton('로그아웃')) || (!says(now, '처리 중') && says(now, '서버 기능을 사용할 수 없습니다'))) && now, 'signed in');
    if (nodes.some(isButton('로그아웃'))) break;
    assert.ok(left, 'sign in keeps failing'); console.log('retry sign in after 503');
  }
  await idle();
}
/** 바쁜 PC에서 연결만 끊긴 경우 같은 요청(같은 요청 번호)을 다시 보낸다. 서버가 준 답은 그대로 쓴다. */
async function request(url, init) {
  for (let left = 8; ; left -= 1) {
    try { return await globalThis.fetch(url, init); } catch (error) { if (!left) throw error; await wait(1500); }
  }
}
const call = async (path, { cookie, body } = {}) => {
  const init = { method: body ? 'POST' : 'GET', headers: { connection: 'close', origin: 'http://127.0.0.1:9091',
    ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}) };
  let response = await request(`${api}${path}`, init);
  // 503은 DB 연결이 늦어 처리하지 못한 것이다. 같은 요청 번호로 다시 보낸다.
  for (let left = 5; response.status === 503 && left; left -= 1) { console.log(`retry ${path} after 503`); await wait(2000); response = await request(`${api}${path}`, init); }
  assert.ok(response.ok, `${path} ${response.status}`);
  return response;
};
const session = async (email, role) => (await call('/auth/login', { body: { email, password: c.password, role } })).headers.get('set-cookie').split(';')[0];
// 공유 PC가 순간 과부하면 DB 연결이 늦어 503이 난다. 세 번 이어서 정상일 때 시작한다.
for (let good = 0, tries = 0; good < 3; tries += 1) {
  assert.ok(tries < 60, 'api is ready');
  good = (await request(`${api}/ready`, { headers: { connection: 'close' } }).catch(() => ({}))).ok ? good + 1 : 0;
  await wait(1000);
}
// M13 시험 환경을 함께 쓴다. 배송지와 동의가 비어 있는 두 번째 고객이 이 시험의 본인이다.
const me = await session(c.other, 'customer'); const stranger = await session(c.customer, 'customer'); const seller = await session(c.sellers[0], 'seller');
const get = async (path, cookie) => (await call(path, { cookie })).json();
const send = async (method, path, cookie, body) => (await request(`${api}${path}`, { method, headers: { connection: 'close',
  origin: 'http://127.0.0.1:9091', ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
...(body ? { body: JSON.stringify(body) } : {}) })).status;
const sql = (text) => execFileSync('ssh', ['WSL-server', `docker exec -i ${process.env.QA_M14_NAME ?? 'shoppingmall-m13fix-20261224'}-pg psql -v ON_ERROR_STOP=1 -U postgres -d ${m.database} -At`], { input: text }).toString().trim();
const addresses = () => get('/customer/addresses', me);
const consent = () => get('/customer/preferences', me);
const consentRows = () => Number(sql(`SELECT count(*) FROM notification_preferences p JOIN account_identities i ON i.account_id=p.account_id WHERE i.identifier='${c.other}';`));
const lines = async () => (await readAll()).split('\n');
const notice = async (part) => (await until((nodes) => nodes.find(({ text }) => text.includes(part)), part)).text;
/** 화면 위쪽 안내 한 줄. 없으면 빈 글자다. */
const said = () => { const nodes = dump(); const menu = nodes.find(isButton('찜·재입고'));
  return nodes.filter(({ text, top }) => text && menu && top > menu.top).map(({ text }) => text).find((text) => /주세요|습니다|요\.$/.test(text)) ?? ''; };
async function profile() { await press('배송지·알림'); await find(({ text }) => text === '배송지', 'profile'); }
const isSwitch = (label) => (node) => node.label === label && node.type === 'android.widget.Switch';
const on = async (label) => (await find(isSwitch(label), label)).checked;
async function flip(label) { const before = await find(isSwitch(label), label); tap(before); await wait(500); assert.equal(await on(label), !before.checked, `${label} flipped`); }
const fields = { label: '배송지 이름', recipientName: '받는 사람', phone: '연락처', postalCode: '우편번호', line1: '주소', line2: '상세 주소' };
async function fill(values) { for (const [key, value] of Object.entries(values)) await type(fields[key], value); }
const home = { label: 'home', recipientName: 'QA One', phone: '010-0000-1111', postalCode: '04524', line1: '1 Test-ro', line2: '101' };
const start = async () => {
  await until((nodes) => nodes.some(({ label }) => ['로그인', '구매자 로그인', '로그아웃'].includes(label)), 'app', 90000);
  if (!dump().some(isButton('로그아웃'))) await signIn();
};

const steps = {
  // 1. 로그인 전 차단, 처음 고객의 화면
  async empty() {
    await until((nodes) => nodes.some(({ label }) => ['로그인', '로그아웃'].includes(label)), 'app', 90000);
    if (dump().some(isButton('로그아웃'))) await press('로그아웃');
    await press('배송지·알림'); seen.loginNotice = await notice('로그인 후 이용');
    await signIn(); await profile();
    assert.deepEqual(await addresses(), []); assert.equal(consentRows(), 0);
    assert.ok((await lines()).includes('저장된 배송지가 없습니다.')); shot('empty');
    assert.equal(await on('기본 배송지로 설정'), true);
    for (const label of ['이메일 수신 동의', '문자 수신 동의']) assert.equal(await on(label), false);
    assert.equal(await enabled('푸시 수신 동의 해제'), false);
  },
  // 2. 빈 칸과 잘못된 값은 저장되지 않고, 입력한 값은 남는다
  async invalid() {
    await start(); await profile();
    seen.invalid = {};
    await press('배송지 저장'); seen.invalid.blank = said(); shot('blank'); assert.equal(seen.invalid.blank, "'배송지 이름' 칸을 입력해 주세요.");
    await fill({ ...home, postalCode: '0452' }); await press('배송지 저장'); seen.invalid.postal = said(); shot('bad-postal'); assert.equal(seen.invalid.postal, '우편번호는 숫자 5자리로 입력해 주세요.');
    assert.equal((await find(isField('우편번호'), 'postal')).text, '0452', 'input is kept');
    await fill({ postalCode: '04524', phone: '12345' }); await press('배송지 저장'); seen.invalid.phone = said(); assert.equal(seen.invalid.phone, '연락처는 010-1234-5678처럼 입력해 주세요.');
    assert.deepEqual(await addresses(), []);
  },
  // 3. 저장, 두 번째 배송지, 다시 열기
  async save() {
    await start(); await profile(); await fill(home); await press('배송지 저장'); await notice('배송지를 저장했습니다');
    assert.equal((await find(isField('배송지 이름'), 'cleared')).text.includes('home'), false);
    const [saved] = await addresses(); for (const [key, value] of Object.entries(home)) assert.equal(saved[key], value);
    await fill({ ...home, label: 'office', line1: '2 Work-ro' }); await press('배송지 저장'); await notice('배송지를 저장했습니다');
    seen.defaults = (await addresses()).map(({ label, isDefault }) => [label, isDefault]); assert.deepEqual(seen.defaults, [['home', true], ['office', false]]);
    await press('상품'); await profile(); await find(({ text }) => text === 'home · 기본', 'default'); shot('list');
    const all = await lines();
    for (const line of ['home · 기본', 'office', 'QA One · ***-***-1111', '04524 1 Test-ro 101', '04524 2 Work-ro 101']) assert.ok(all.includes(line), line);
    assert.equal(all.some((line) => line.includes('010-0000-1111')), false);
  },
  // 3-1. 고치기·취소·기본 바꾸기·삭제 확인·다른 기기에서 지운 배송지
  async manage() {
    await start(); await profile();
    await press('office 수정'); assert.equal((await find(isField('연락처'), 'phone')).text, home.phone); shot('edit');
    await fill({ line1: '9 Cancel-ro' }); await press('수정 취소'); assert.equal((await addresses())[1].line1, '2 Work-ro');
    await press('office 수정'); await fill({ line1: '3 New-ro' }); await flip('기본 배송지로 설정'); await press('수정 저장'); await notice('배송지를 수정했습니다');
    assert.deepEqual((await addresses()).map(({ label, line1, isDefault }) => [label, line1, isDefault]), [['office', '3 New-ro', true], ['home', '1 Test-ro', false]]);
    await press('home 삭제'); await notice('이미 주문한 상품의 배송지는 바뀌지 않습니다'); shot('delete-confirm');
    await press('home 삭제 취소'); assert.equal((await addresses()).length, 2);
    await press('home 삭제'); await press('home 삭제 확인'); await notice('배송지를 삭제했습니다');
    assert.deepEqual((await addresses()).map(({ label }) => label), ['office']);
    // 같은 내용이라도 지운 뒤에는 새로 저장된다
    await fill(home); await press('배송지 저장'); await notice('배송지를 저장했습니다'); const again = (await addresses()).find(({ label }) => label === 'home'); assert.ok(again);
    await press('home 수정'); assert.equal(await send('DELETE', `/customer/addresses/${again.id}`, me), 200);
    await press('수정 저장'); await notice('이미 삭제된 배송지입니다'); assert.deepEqual((await addresses()).map(({ label }) => label), ['office']);
  },
  // 4. 저장을 누르기 전에는 서버 동의가 바뀌지 않는다. 저장하면 유지되고 푸시는 해제만 된다
  async consent() {
    await start(); await profile();
    await flip('이메일 수신 동의'); assert.equal(consentRows(), 0); shot('unsaved-consent');
    await press('상품'); await profile(); seen.unsavedKept = await on('이메일 수신 동의'); assert.equal(seen.unsavedKept, false);
    await flip('이메일 수신 동의'); await press('수신 설정 저장'); await notice('서버 수신 설정을 저장했습니다');
    assert.deepEqual(await consent(), { marketingEmail: true, marketingSms: false, push: false });
    // 푸시 동의는 웹에서 켠다. 앱에서 다른 항목을 저장해도 유지돼야 한다
    assert.equal(await send('PUT', '/customer/preferences', me, { marketingEmail: true, marketingSms: false, push: true }), 200);
    await press('상품'); await profile(); await flip('문자 수신 동의'); await press('수신 설정 저장'); await notice('서버 수신 설정을 저장했습니다');
    assert.deepEqual(await consent(), { marketingEmail: true, marketingSms: true, push: true });
    await press('푸시 수신 동의 해제'); assert.equal((await consent()).push, true, 'not saved yet'); assert.equal(await enabled('푸시 수신 동의 해제'), false);
    await press('수신 설정 저장'); await notice('서버 수신 설정을 저장했습니다');
    assert.deepEqual(await consent(), { marketingEmail: true, marketingSms: true, push: false });
    shell('am', 'force-stop', app); shell('monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
    await until((nodes) => nodes.some(isButton('로그아웃')), 'restored session', 60000);
    await profile(); assert.equal(await on('이메일 수신 동의'), true); assert.equal(await on('문자 수신 동의'), true); shot('consent-restored');
  },
  // 5. 저장 응답을 잃은 뒤 다시 누르기
  async lost() {
    await start(); await profile(); const before = (await addresses()).length;
    await fill({ ...home, label: 'lost' }); await proxy('lost', '/customer/addresses'); await press('배송지 저장'); await notice('연결하지 못했습니다');
    await proxy(''); seen.lostInput = (await find(isField('배송지 이름'), 'kept')).text; shot('lost');
    await press('배송지 저장'); await notice('배송지를 저장했습니다');
    seen.savedAfterRetry = (await addresses()).filter(({ label }) => label === 'lost').length;
    assert.equal(seen.savedAfterRetry, 1); assert.equal((await addresses()).length, before + 1); shot('after-retry');
    await flip('문자 수신 동의'); await proxy('lost', '/customer/preferences'); await press('수신 설정 저장'); await notice('연결하지 못했습니다');
    await proxy(''); assert.equal((await consent()).marketingSms, false); await press('수신 설정 저장'); await notice('서버 수신 설정을 저장했습니다');
    assert.deepEqual(await consent(), { marketingEmail: true, marketingSms: false, push: false });
  },
  // 6. 조회 실패 화면. 실패 화면에서 그대로 저장하면 서버 동의가 어떻게 되는지도 본다
  async failure() {
    await start(); await press('상품');
    await proxy('503', '/customer/addresses'); await press('배송지·알림'); await notice('서버 기능을 사용할 수 없습니다');
    seen.addressFailure = { lines: (await lines()).filter((line) => /office|배송지|서버/.test(line)), email: await on('이메일 수신 동의') }; shot('address-503');
    assert.ok(seen.addressFailure.lines.some((line) => line.includes('배송지를 불러오지 못했습니다')) && !seen.addressFailure.lines.includes('저장된 배송지가 없습니다.')); assert.equal(seen.addressFailure.email, true);
    await proxy(''); shell('am', 'force-stop', app); shell('monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
    await until((nodes) => nodes.some(isButton('로그아웃')), 'restored session', 60000);
    await proxy('503', '/customer/preferences'); await press('배송지·알림'); await notice('서버 기능을 사용할 수 없습니다');
    const before = await consent();
    await find(({ text }) => text.includes('수신 설정을 불러오지 못했습니다'), 'unknown consent'); shot('consent-503');
    assert.equal(await find(isSwitch('이메일 수신 동의'), 'guess', { missing: true }), undefined);
    assert.equal(await find(isButton('수신 설정 저장'), 'save', { missing: true }), undefined);
    await proxy(''); await press('수신 설정 다시 불러오기'); assert.equal(await on('이메일 수신 동의'), true);
    assert.deepEqual(await consent(), before);
    await profile(); await proxy('401', '/customer/addresses'); await press('배송지·알림');
    await until((nodes) => nodes.some(isButton('구매자 로그인')), 'login screen');
    assert.equal(says(dump(), 'office'), false); shot('expired'); await proxy('');
  },
  // 7. 다른 고객·다른 역할·비로그인·잘못된 값
  async guards() {
    const [mine] = await addresses(); const body = { ...home, isDefault: true };
    seen.guards = { strangerSees: (await get('/customer/addresses', stranger)).some(({ id }) => id === mine.id),
      strangerEdit: await send('PUT', `/customer/addresses/${mine.id}`, stranger, body), strangerDelete: await send('DELETE', `/customer/addresses/${mine.id}`, stranger),
      seller: await send('GET', '/customer/addresses', seller), sellerConsent: await send('PUT', '/customer/preferences', seller, { marketingEmail: true, marketingSms: true, push: true }),
      anonymous: await send('GET', '/customer/addresses'), anonymousConsent: await send('GET', '/customer/preferences'),
      badConsent: await send('PUT', '/customer/preferences', me, { marketingEmail: 'yes', marketingSms: true, push: true }) };
    assert.deepEqual(seen.guards, { strangerSees: false, strangerEdit: 404, strangerDelete: 404, seller: 403, sellerConsent: 403, anonymous: 401, anonymousConsent: 401, badConsent: 400 });
    seen.db = { addresses: (await addresses()).map(({ label, isDefault }) => [label, isDefault]), consent: await consent(),
      audit: sql(`SELECT a.action||' '||count(*) FROM audit_events a JOIN account_identities i ON i.account_id=a.actor_account_id WHERE i.identifier='${c.other}' AND a.action LIKE 'customer.%' GROUP BY a.action ORDER BY 1;`).split('\n') };
  },
};

const wanted = process.argv.slice(2);
for (const [name, step] of Object.entries(steps)) {
  if (wanted.length && !wanted.includes(name)) continue;
  const started = Date.now();
  await step(); passes.push(name);
  console.log(`ok ${name} ${Math.round((Date.now() - started) / 1000)}s`);
}
writeFileSync(`${evidence}/m14fix-result${wanted.length ? `-${wanted[0]}` : ''}.json`, JSON.stringify({ systemId: m.systemId, passes, seen }, null, 1));
console.log(`M14_NATIVE_PASS=${passes.length} ${JSON.stringify(seen, null, 1)}`);
