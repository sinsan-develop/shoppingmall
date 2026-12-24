// 시험 전용: 전용 에뮬레이터(emulator-5580)의 개발 앱을 adb로 조작해 푸시 기기 등록 화면을 확인한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';

const root = 'D:/tmp/shoppingmall-m17-20261224';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const m = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');

// 앱과 격리 API 사이의 루프백 중계. 앱의 로그인 쿠키는 메모리에만 두고, 실제 토큰을 받을 수 없는 환경에서 앱 대신 시험 토큰을 등록할 때만 쓴다.
const relay = { cookie: '', fail: '', posts: 0 };
const server = http.createServer((request, reply) => {
  if (request.headers.cookie) relay.cookie = request.headers.cookie;
  const pushPath = request.url.startsWith('/customer/push-devices');
  if (pushPath && request.method === 'POST') relay.posts += 1;
  if (pushPath && relay.fail) { reply.writeHead(Number(relay.fail), { 'content-type': 'application/json' }).end('{}'); return; }
  const upstream = http.request({ host: '127.0.0.1', port: 9092, path: request.url, method: request.method,
    headers: { ...request.headers, host: '127.0.0.1:9092', connection: 'close' } }, (response) => {
    reply.writeHead(response.statusCode, response.headers); response.pipe(reply);
  });
  upstream.on('error', () => request.socket.destroy()); request.pipe(upstream);
});
await new Promise((resolve) => { server.listen(9095, '127.0.0.1', resolve); });

const seen = {};
const adb = (...args) => execFileSync(adbPath, ['-s', device, ...args], { maxBuffer: 32e6 });
const shell = (...args) => adb('shell', ...args).toString('utf8');
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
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
const shot = (name) => writeFileSync(`${evidence}/m17-${name}.png`, adb('exec-out', 'screencap', '-p'));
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
async function signIn() {
  await press('로그인'); await type('이메일', c.customer); await type('비밀번호', c.password);
  tap(await until((nodes) => nodes.find(isButton('구매자 로그인')), 'login button')); await until((nodes) => nodes.some(isButton('로그아웃')), 'signed in', 60000); await idle();
}

const api = async (path, { cookie, method = 'GET', body } = {}) => {
  const init = { method, headers: { connection: 'close', origin: 'http://127.0.0.1:9091',
    ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), 'idempotency-key': randomUUID() },
  ...(body ? { body: JSON.stringify(body) } : {}) };
  // 공유 서버가 바쁘면 DB 연결이 1초 안에 안 되어 5xx가 난다. 같은 요청 번호로 다시 보낸다.
  let response = await fetch(`http://127.0.0.1:9092${path}`, init);
  for (let left = 8; response.status >= 500 && left; left -= 1) { console.log(`retry ${path} ${response.status}`); await wait(1500); response = await fetch(`http://127.0.0.1:9092${path}`, init); }
  assert.ok(response.ok, `${method} ${path} ${response.status}`); return response;
};
const json = async (path, options) => (await api(path, options)).json();
const signedIn = async () => (await api('/auth/login', { method: 'POST', body: { email: c.customer, password: c.password, role: 'customer' } })).headers.get('set-cookie').split(';')[0];
const registerFor = (cookie) => api('/customer/push-devices', { method: 'POST', cookie, body: { provider: 'expo', platform: 'android',
  installationId: randomUUID(), token: `ExponentPushToken[${randomBytes(16).toString('hex')}]` } });
const sql = (text) => execFileSync('ssh', ['WSL-server', `docker exec -i shoppingmall-m17-20261224-pg psql -v ON_ERROR_STOP=1 -U postgres -d ${m.database} -At`], { input: text }).toString().trim();
const devices = () => sql("SELECT status||':'||coalesce(disabled_reason,'-')||':'||(token_ciphertext IS NULL) FROM push_devices ORDER BY registered_at,id;").split('\n').filter(Boolean);
const consent = () => json('/customer/preferences', { cookie: relay.cookie });
const line = (start) => find(({ text }) => text.startsWith(start), start);
/** 확인이 끝난 등록 상태. 서버가 바빠 조회만 실패했으면 고객처럼 다시 확인을 누른다. */
const state = async () => {
  for (let left = 8; ; left -= 1) {
    await line('이 기기 푸시 등록 · ');
    const text = await until((nodes) => nodes.map((node) => node.text).find((value) => value.startsWith('이 기기 푸시 등록 · ') && !value.endsWith('확인 중')), 'settled');
    const value = text.split(' · ')[1];
    if (value !== '확인하지 못함' || relay.fail || !left) return value;
    console.log('retry status'); await press('등록 상태 다시 확인');
  }
};
const settled = async (wanted) => assert.equal(await state(), wanted);
const message = async (part) => (await until((nodes) => nodes.find(({ text }) => text.includes(part)), part)).text;
// 버튼은 상태 줄 바로 아래에 모여 있으므로 그 줄이 보이는 화면만 본다
const absent = async (label) => { await line('이 기기 푸시 등록 · '); await find(isButton('등록 상태 다시 확인'), 'refresh'); assert.equal(dump().some(isButton(label)), false, `${label} is absent`); };
const isSwitch = (label) => (node) => node.label === label && node.type === 'android.widget.Switch';
/** 서버가 바빠 해제만 실패했으면 다시 누른다. 활성 등록이 남은 수로 결과를 확인한다. */
async function removeBy(label, remaining) {
  for (let left = 5; devices().filter((row) => row.startsWith('active')).length !== remaining; left -= 1) { assert.ok(left, label); await state(); await press(label); await wait(1500); }
  await message('기기 등록을 해제했습니다');
}
async function profile() { await press('상품'); await press('배송지·알림'); await line('이 기기 푸시 등록 · '); }
const start = async () => { await until((nodes) => nodes.some(({ label }) => ['로그인', '로그아웃'].includes(label)), 'app', 90000); if (!dump().some(isButton('로그아웃'))) await signIn(); };

const steps = {
  // 1. 권한 전에는 이유만 알리고 권한 창을 띄우지 않는다. 허용한 뒤에는 설정 부족을 알린다
  async setup() {
    await start(); await profile(); assert.equal(await state(), '등록 안 됨'); shot('none');
    if (!shell('dumpsys', 'package', app).includes('POST_NOTIFICATIONS: granted=true')) {
      await press('이 기기 등록'); seen.permission = await message('Android 알림 권한을 먼저'); shot('permission');
      await press('Android 알림 권한 요청'); const allow = await until((nodes) => nodes.find(({ owner, text }) => owner !== app && /^(Allow|허용)$/.test(text)), 'system prompt');
      tap(allow); await wait(800);
    }
    await press('이 기기 등록'); seen.setup = await message('푸시 연결 설정이 없어'); shot('setup');
    assert.equal(await state(), '등록 안 됨'); assert.equal(relay.posts, 0); assert.deepEqual(devices(), []);
  },
  // 2. 동의는 저장할 때만 바뀌고 기기를 등록하지 않는다
  async consent() {
    await start(); await profile(); assert.equal((await consent()).push, false);
    const before = await find(isSwitch('푸시 수신 동의'), 'consent'); assert.equal(before.checked, false); tap(before); await wait(500);
    assert.equal((await consent()).push, false); for (let left = 5; !(await consent()).push; left -= 1) { assert.ok(left, 'consent saved'); await press('수신 설정 저장'); await wait(1000); }
    await message('서버 수신 설정을 저장했습니다');
    seen.consent = await consent(); assert.equal(seen.consent.push, true); assert.deepEqual(devices(), []); shot('consent');
  },
  // 3. 등록됨 표시, 실제 주문으로 만든 알림의 발송, 해제
  async registered() {
    await start(); await profile(); await registerFor(relay.cookie); await registerFor(await signedIn());
    await press('등록 상태 다시 확인'); await settled('등록됨'); await line('다른 로그인에 등록된 기기 1대'); await absent('이 기기 등록'); shot('registered');
    const cookie = relay.cookie; const [address] = await json('/customer/addresses', { cookie });
    const hold = await json('/customer/checkout/reservations', { cookie, method: 'POST' });
    await api('/customer/checkout/orders', { cookie, method: 'POST', body: { reservationId: hold.id, addressId: address.id, expectedPayableWon: hold.quote.totalWon, selections: {} } });
    for (let left = 40; ; left -= 1) { seen.sent = await (await fetch('http://127.0.0.1:9094/__qa')).json(); if (seen.sent.length) break; assert.ok(left, 'sent'); await wait(1000); }
    const sent = seen.sent.flatMap(({ send = [] }) => send); assert.equal(sent.length, 2);
    for (const item of sent) { assert.equal(item.expoToken, true); assert.deepEqual(item.data, { screen: 'orders' }); assert.equal(/[0-9]|고추/.test(item.body), false); }
    // 공급자가 받은 것만으로는 부족하다. 서버가 발송 결과를 기록했는지도 본다
    const recorded = () => sql("SELECT j.status||':'||string_agg(p.status,',') FROM notification_jobs j JOIN push_deliveries p ON p.job_id=j.id GROUP BY j.id,j.status;");
    for (let left = 15; (seen.recorded = recorded()) !== 'SENT:TICKETED,TICKETED'; left -= 1) { assert.ok(left, `recorded ${seen.recorded}`); await wait(1000); }
    await removeBy('다른 기기 1 등록 해제', 1); await absent('다른 기기 1 등록 해제'); assert.equal(await state(), '등록됨');
    await removeBy('이 기기 등록 해제', 0); assert.equal(await state(), '등록 안 됨'); shot('removed');
    seen.removed = devices(); assert.equal(seen.removed.length, 2); assert.ok(seen.removed.every((row) => row.startsWith('disabled:') && row.endsWith(':true')));
  },
  // 4. 조회 실패는 등록 안 됨으로 보이지 않는다
  async failure() {
    await start(); await profile(); relay.fail = '503'; await press('등록 상태 다시 확인'); await settled('확인하지 못함'); await absent('이 기기 등록'); shot('unknown');
    relay.fail = ''; await press('등록 상태 다시 확인'); await settled('등록 안 됨');
  },
  // 5. 로그아웃하면 등록이 끝난다
  async logout() {
    await start(); await profile(); await registerFor(relay.cookie); await press('등록 상태 다시 확인'); await settled('등록됨');
    await press('로그아웃'); await until((nodes) => nodes.some(isButton('로그인')), 'signed out');
    seen.logout = devices().at(-1); assert.match(seen.logout, /^disabled:.*:true$/);
    seen.jobs = sql("SELECT kind||':'||channel||':'||status FROM notification_jobs ORDER BY 1;").split('\n');
  },
};
const wanted = process.argv.slice(2);
const onlyAt = Date.now();
try {
  for (const [name, step] of Object.entries(steps)) {
    if (wanted.length && !wanted.includes(name)) continue;
    const began = Date.now(); await step(); console.log(`ok ${name} ${Math.round((Date.now() - began) / 1000)}s (${Math.round((Date.now() - onlyAt) / 1000)}s)`);
  }
  writeFileSync(`${evidence}/m17-result${wanted.length ? `-${wanted.join('-')}` : ''}.json`, JSON.stringify({ systemId: m.systemId, seen }, null, 1));
  console.log(JSON.stringify(seen, null, 1));
} finally { server.close(); server.closeAllConnections(); }
