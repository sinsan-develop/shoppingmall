// 시험 전용: 전용 에뮬레이터(emulator-5580)의 개발 앱과 브라우저를 adb로 조작해 PG 모의 결제와 앱 복귀를 확인한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';

const root = 'D:/tmp/shoppingmall-m18-20261224';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
const sql = (text) => execFileSync('ssh', ['WSL-server', 'docker exec -i shoppingmall-m18-20261224-pg psql -v ON_ERROR_STOP=1 -U postgres -d shoppingmall_s7_pg_a0180018 -qAt'], { input: text }).toString().trim();
const systemId = sql('SELECT system_identifier FROM pg_control_system();');
assert.notEqual(systemId, '7622490131194466339');

// 앱·브라우저와 격리 API 사이의 루프백 중계. 완료 요청만 골라 응답을 잃게(lost) 한다.
const relay = { fault: '', calls: [], cookie: '' };
const server = http.createServer((request, reply) => {
  const name = request.url.startsWith('/payments/pg-mock/') ? request.url.split('/').at(-1) : '';
  if (name) relay.calls.push(name);
  if (request.headers.cookie) relay.cookie = request.headers.cookie;
  const fault = name === 'complete' ? relay.fault : ''; if (fault) relay.fault = '';
  const upstream = http.request({ host: '127.0.0.1', port: 9092, path: request.url, method: request.method,
    headers: { ...request.headers, host: '127.0.0.1:9092', connection: 'close' } }, (response) => {
    if (fault === 'lost') { response.resume(); response.on('end', () => request.socket.destroy()); return; }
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
const shot = (name) => writeFileSync(`${evidence}/m18-${name}.png`, adb('exec-out', 'screencap', '-p'));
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
async function signIn(email = c.emails.customerA) {
  await press('로그인'); await type('이메일', email); await type('비밀번호', c.password);
  tap(await until((nodes) => nodes.find(isButton('구매자 로그인')), 'login button')); await until((nodes) => nodes.some(isButton('로그아웃')), 'signed in', 60000); await idle();
}

const count = (name) => relay.calls.filter((value) => value === name).length;
const state = () => JSON.parse(sql(`SELECT json_build_object('attempts',(SELECT string_agg(status,',' ORDER BY created_at) FROM payment_attempts),
  'events',(SELECT count(*) FROM payment_events),'orders',(SELECT string_agg(status,',' ORDER BY created_at) FROM checkout_orders),
  'stock',(SELECT on_hand_quantity FROM inventory_levels WHERE option_id='${c.optionId}'));`));
const says = (part, limit = 40000) => until((nodes) => nodes.some(({ owner, text }) => owner === app && text.includes(part)), part, limit);
const quiet = (part) => assert.equal(dump().some(({ text }) => text.includes(part)), false, `${part} is not shown`);
const start = async () => { await until((nodes) => nodes.some(({ label }) => ['로그인', '로그아웃'].includes(label)), 'app', 90000); if (!dump().some(isButton('로그아웃'))) await signIn(); };
const front = (name) => shell('monkey', '-p', name, '-c', 'android.intent.category.LAUNCHER', '1');
/** 새 주문을 앱 화면으로 만든다. 장바구니에 담는 일만 서버에 직접 요청한다. */
async function order() {
  await press('상품'); assert.ok(relay.cookie);
  const put = await fetch(`http://127.0.0.1:9092/customer/cart/items/${c.optionId}`, { method: 'PUT', headers: { connection: 'close', cookie: relay.cookie, origin: 'http://127.0.0.1:9091', 'content-type': 'application/json' }, body: JSON.stringify({ quantity: 1 }) });
  assert.ok(put.ok, `cart ${put.status}`);
  await press('장바구니'); await press('재고 예약'); await press('주문 생성'); await find(isButton('PG 브라우저 모의 결제'), 'pay button');
}
const browserButton = (label) => until((nodes) => nodes.find((node) => node.owner === 'com.android.chrome' && [node.text, node.label].includes(label) && node.enabled), label, 60000);
async function pay() { await press('PG 브라우저 모의 결제'); await browserButton('모의 승인'); }
/** 결제창에서 고르고 앱으로 돌아온다. 브라우저가 자동으로 앱을 열지 않으면 화면의 링크를 누른다. */
async function choose(label) {
  tap(await browserButton(label));
  const next = await until((nodes) => (nodes.some(({ owner }) => owner === app) ? { back: true } : nodes.find(({ text, label: name }) => [text, name].includes('앱으로 돌아가기'))), 'return to the app', 30000);
  if (!next.back) { seen.link = (seen.link ?? 0) + 1; tap(next); await until((nodes) => nodes.some(({ owner }) => owner === app), 'app by link', 30000); }
}
const backToApp = async () => { front(app); await until((nodes) => nodes.some(({ owner }) => owner === app), 'app in front'); };

const steps = {
  // 1. 거절하면 같은 주문으로 다시 결제할 수 있고, 앱에서도 취소할 수 있다
  async declined() {
    await start(); seen.before = state(); await order(); await pay(); shot('authorize'); await choose('모의 거절'); await says('PG 모의 결제가 거절됐습니다'); shot('declined');
    assert.equal(state().orders, 'PENDING_PAYMENT'); await pay(); await backToApp(); assert.equal((await find(isButton('PG 브라우저 모의 결제'), 'pay')).enabled, false); shot('waiting');
    await press('PG 결제 취소'); await says('PG 모의 결제를 취소했습니다'); assert.equal(count('cancel'), 1); assert.equal(count('complete'), 1);
  },
  // 2. 완료 응답을 잃어도 다시 보내지 않고 조회로 확정을 알린다
  async lost() {
    await start(); relay.fault = 'lost'; const sent = count('complete'); await pay(); await choose('모의 승인'); await says('승인과 주문 확정을 확인했습니다'); shot('paid');
    assert.equal(relay.fault, ''); assert.equal(count('complete'), sent + 1); seen.lost = state(); assert.equal(seen.lost.orders, 'PAID'); assert.equal(seen.lost.stock, seen.before.stock - 1);
  },
  // 3. 다른 화면을 보는 동안 돌아와도 결과를 받고, 저장하지 못한 승인은 확정하지 않는다. 그다음 같은 주문을 다시 결제한다
  async unstored() {
    await start(); await order(); await pay(); await backToApp(); await press('상품'); front('com.android.chrome');
    sql(`CREATE FUNCTION qa_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa fault'; END $$; CREATE TRIGGER qa_break BEFORE INSERT ON payment_events FOR EACH ROW EXECUTE FUNCTION qa_break();`);
    try { await choose('모의 승인'); await says('결제 처리 결과를 확인하지 못했습니다'); } finally { sql('DROP TRIGGER qa_break ON payment_events; DROP FUNCTION qa_break();'); }
    quiet('주문 확정을 확인했습니다'); shot('unconfirmed'); assert.equal(state().orders, 'PAID,PENDING_PAYMENT');
    await press('장바구니'); await press('서버 처리 재확인'); await says('아직 확인되지 않았습니다'); assert.equal(count('reconcile'), 1); assert.equal(state().orders, 'PAID,PENDING_PAYMENT');
    await pay(); await choose('모의 승인'); await says('승인과 주문 확정을 확인했습니다'); seen.retried = state(); assert.equal(seen.retried.orders, 'PAID,PAID'); assert.equal(seen.retried.stock, seen.before.stock - 2);
  },
  // 4. 로그아웃하면 기다리던 결제를 먼저 취소하고, 남은 결제창은 쓸 수 없다
  async logout() {
    await start(); await press('로그아웃'); await signIn(c.emails.customerB); await order(); await pay(); await backToApp(); const cancels = count('cancel');
    await press('로그아웃'); await until((nodes) => nodes.some(isButton('로그인')), 'signed out'); assert.equal(count('cancel'), cancels + 1);
    const completes = count('complete'); front('com.android.chrome'); tap(await browserButton('모의 승인')); await wait(3000);
    // Chrome이 화면 글자를 접근성 정보로 주지 않을 때가 있어 앱을 나갔다 돌아와 다시 읽는다
    shell('input', 'keyevent', 'KEYCODE_HOME'); front('com.android.chrome'); await until((nodes) => nodes.some(({ text }) => text.includes('더 이상 쓸 수 없습니다')), 'closed window'); shot('closed-window');
    assert.equal(count('complete'), completes); await backToApp();
  },
  // 5. 결제 중 앱이 꺼졌다가 복귀 주소로 켜지면 완료를 보내지 않고 확인할 곳을 알린다
  async cold() {
    await start(); const completes = count('complete'); const before = state(); await order(); await pay(); shell('am', 'force-stop', app); await choose('모의 승인');
    await says('이전 결제를 이어받을 수 없습니다', 90000); shot('cold'); assert.equal(count('complete'), completes); const after = state();
    assert.equal(after.events, before.events); assert.equal(after.stock, before.stock); assert.equal(after.orders.split(',').at(-1), 'PENDING_PAYMENT'); quiet('주문 확정을 확인했습니다');
  },
};
const wanted = process.argv.slice(2); const began = Date.now();
try {
  for (const [name, step] of Object.entries(steps)) {
    if (wanted.length && !wanted.includes(name)) continue;
    const at = Date.now(); await step(); console.log(`ok ${name} ${Math.round((Date.now() - at) / 1000)}s (${Math.round((Date.now() - began) / 1000)}s)`);
  }
  seen.final = state();
} finally {
  writeFileSync(`${evidence}/m18-result${wanted.length ? `-${wanted.join('-')}` : ''}.json`, JSON.stringify({ systemId, seen, calls: relay.calls }, null, 1));
  console.log(JSON.stringify({ seen, calls: relay.calls })); server.close(); server.closeAllConnections();
}
