// 시험 전용: 개발 서버(Metro) 없이 설치한 배포판 APK를 전용 에뮬레이터(emulator-5580)에서 확인한다.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { promisify } from 'node:util';

const root = 'D:/tmp/shoppingmall-n07-20261224';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const box = 'shoppingmall-n07-20261224';
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
const info = JSON.parse(readFileSync(`${root}/release/${readdirSync(`${root}/release`).find((name) => name.endsWith('.json'))}`, 'utf8'));
const apkPath = `${root}/release/${info.file}`;
const ssh = (command, input) => execFileSync('ssh', ['WSL-server', command], { input }).toString().trim();
const sql = (text) => ssh(`docker exec -i ${box}-pg psql -v ON_ERROR_STOP=1 -U postgres -d shoppingmall_s7_pg_a0070007 -qAt`, text);
const systemId = sql('SELECT system_identifier FROM pg_control_system();');
assert.notEqual(systemId, '7622490131194466339');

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
const shot = (name) => writeFileSync(`${evidence}/n07-${name}.png`, adb('exec-out', 'screencap', '-p'));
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

const says = (part, limit = 40000) => until((nodes) => nodes.some(({ owner, text }) => owner === app && text.includes(part)), part, limit);
const ready = () => until((nodes) => nodes.some(({ label }) => ['로그인', '로그아웃'].includes(label)), 'app', 90000);
const launch = () => shell('monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
const restart = async () => { shell('cmd', 'statusbar', 'collapse'); shell('am', 'force-stop', app); launch(); return ready(); };
const signedIn = () => until((nodes) => nodes.some(isButton('로그아웃')), 'still signed in', 20000);
const metroOff = () => new Promise((resolve, reject) => { const socket = net.connect(8081, '127.0.0.1', () => { socket.destroy(); reject(new Error('Metro port is open')); }); socket.on('error', () => resolve()); });
const orderRow = () => JSON.parse(sql(`SELECT row_to_json(o) FROM (SELECT id,status,payable_won AS won FROM checkout_orders ORDER BY created_at DESC LIMIT 1) o;`) || 'null');

// 분류 목록이 늦게 오면 '검색' 버튼이 밀려 다른 분류가 눌리므로, 다 불러온 뒤에 누른다
const search = async () => { await press('상품'); await until((nodes) => !nodes.some(({ text }) => text.includes('불러오는 중')), 'categories'); await wait(500); await press('검색'); };

const steps = {
  // 1. 배포할 그 파일을 새로 설치하고, 개발 서버와 포트 연결 없이 첫 화면이 열린다
  async install() {
    await metroOff();
    assert.equal(createHash('sha256').update(readFileSync(apkPath)).digest('hex'), info.sha256);
    if (shell('pm', 'list', 'packages', app).includes(app)) adb('uninstall', app);
    assert.match(adb('install', apkPath).toString(), /Success/); adb('reverse', '--remove-all'); assert.equal(adb('reverse', '--list').toString().trim(), '');
    const installed = shell('dumpsys', 'package', app);
    assert.equal(/ DEBUGGABLE /.test(installed), false); assert.match(installed, new RegExp(`versionCode=${info.versionCode} `));
    adb('logcat', '-c'); launch(); await ready(); shot('first-run'); seen.installed = true;
  },
  // 2. 격리 서버의 상품을 보여 주고 로그인한다
  async browse() {
    await search(); await find(isButton('qa-a0070007-고추 상세'), 'product'); shot('products');
    await signIn(); shot('signed-in');
  },
  // 3. 앱 화면으로 상품을 담아 주문을 만들고, 모의 결제 버튼은 어디에도 없다
  async order() {
    await ready(); await search(); await press('qa-a0070007-고추 상세');
    const option = await find(({ label, type }) => label.endsWith(' 담기') && type !== 'android.widget.EditText', 'add to cart'); await press(option.label);
    await press('장바구니'); await press('재고 예약'); await press('주문 생성'); await says('PENDING_PAYMENT');
    seen.order = orderRow(); assert.equal(seen.order.status, 'PENDING_PAYMENT');
    assert.equal(await find(({ label }) => label.includes('모의'), 'mock payment button', { missing: true }), undefined); shot('ordered');
  },
  // 4. 결제가 끝난 주문을 앱에서 조회한다. 결제 완료 자료만 루프백 전용 모의 서버로 만든다
  async lookup() {
    await ready(); const { id } = orderRow();
    ssh(`cd /home/daon/deploy/${box}/src && docker exec -i ${box}-pay node --input-type=module -`, `const o='http://127.0.0.1:9093',h={origin:'http://127.0.0.1:9091','content-type':'application/json'};
      const { emails, password } = JSON.parse((await import('node:fs')).readFileSync('/work/n07-credential.json'));
      const login = await fetch(o+'/auth/login',{method:'POST',headers:h,body:JSON.stringify({email:emails.customerA,password,role:'customer'})});
      const cookie = login.headers.getSetCookie().map((v)=>v.split(';')[0]).join('; ');
      const paid = await fetch(o+'/customer/checkout/orders/${id}/payment-attempts',{method:'POST',headers:{...h,cookie,'idempotency-key':'${randomUUID()}'},body:JSON.stringify({testOutcome:'approve'})});
      if (!paid.ok) { console.error(paid.status, await paid.text()); process.exit(1); }`);
    seen.paid = orderRow(); assert.equal(seen.paid.status, 'PAID');
    await press('주문·배송'); await press((await find(({ label }) => label.endsWith(`· ${seen.paid.won.toLocaleString('ko-KR')}원`), 'paid order')).label); await find(({ text }) => text.includes('출고 상태'), 'shipment'); shot('order');
  },
  // 5. 앱을 완전히 끄고 다시 켜도 로그인이 유지되고, 로그아웃하면 풀린다
  async session() {
    await restart(); await signedIn(); shot('session-kept');
    await press('로그아웃'); await until((nodes) => nodes.some(isButton('로그인')), 'signed out'); await restart();
    await wait(4000); assert.ok(dump().some(isButton('로그인')), 'stays signed out');
  },
  // 6. 서버가 멈추면 멈추거나 꺼지지 않고 연결 실패를 알리고, 서버가 돌아오면 다시 된다
  async down() {
    await ready(); ssh(`docker stop -t 2 ${box}-api`);
    try { await search(); await says('연결하지 못했습니다', 60000); shot('server-down'); } finally { ssh(`docker start ${box}-api`); }
    const url = `${info.apiOrigin}/ready`; const end = Date.now() + 60000;
    for (;;) { if ((await fetch(url).catch(() => undefined))?.ok) break; assert.ok(Date.now() < end, 'api back'); await wait(500); }
    await press('검색'); await find(isButton('qa-a0070007-고추 상세'), 'product again');
  },
  // 7. 빌드에 넣은 서버가 아닌 HTTP 주소는 앱이 접속하지 않는다. 서버 응답이 다른 주소로 보내는 경우로 확인한다
  async blocked() {
    await restart(); const hits = []; const other = http.createServer((request, reply) => { hits.push(request.url); reply.end('{}'); });
    await new Promise((resolve) => { other.listen(9096, '127.0.0.1', resolve); });
    // 앱이 쓰는 서버 자리에 잠깐 세우는 대역. 같은 서버로는 한 번 돌려보내 실제로 따라가는지도 본다
    const stub = (to) => ssh(`docker stop -t 2 ${box}-api >/dev/null; docker rm -f ${box}-stub >/dev/null 2>&1; docker run -d --name ${box}-stub --network host --memory 128m node:22-alpine node -e "require('http').createServer((q,r)=>{console.log(q.url);if(q.url==='/arrived'){r.writeHead(503);return r.end('{}')}r.writeHead(302,{location:'${to}'});r.end()}).listen(9092,'${new URL(info.apiOrigin).hostname}')"`);
    try {
      // 동기 실행은 이 프로세스의 대조 서버까지 멈추므로 이 요청만 비동기로 보낸다
      assert.match((await promisify(execFile)(adbPath, ['-s', device, 'shell', `printf 'GET /control HTTP/1.0\r\n\r\n' | nc -w 5 10.0.2.2 9096`])).stdout, /200/); assert.deepEqual(hits, ['/control']);
      stub(`${info.apiOrigin}/arrived`); await wait(1500); await search(); await wait(1500); assert.match(ssh(`docker logs ${box}-stub`), /\/arrived/);
      stub('http://10.0.2.2:9096/blocked'); await wait(1500); adb('logcat', '-c'); await press('검색'); await says('연결하지 못했습니다', 60000); await wait(1500); shot('other-http');
      seen.redirects = ssh(`docker logs ${box}-stub`).split('\n').length; assert.ok(seen.redirects > 0); assert.deepEqual(hits, ['/control']);
    } finally { ssh(`docker rm -f ${box}-stub >/dev/null 2>&1; docker start ${box}-api`); other.close(); other.closeAllConnections(); }
  },
};
const wanted = process.argv.slice(2); const began = Date.now();
try {
  for (const [name, step] of Object.entries(steps)) {
    if (wanted.length && !wanted.includes(name)) continue;
    const at = Date.now(); await step(); console.log(`ok ${name} ${Math.round((Date.now() - at) / 1000)}s (${Math.round((Date.now() - began) / 1000)}s)`);
  }
  assert.equal(/FATAL EXCEPTION|ReactNativeJS.*(Error|Exception)/.test(adb('logcat', '-d').toString('utf8').split('\n').filter((line) => /AndroidRuntime|ReactNativeJS/.test(line)).join('\n')), false);
} finally {
  writeFileSync(`${evidence}/n07-result${wanted.length ? `-${wanted.join('-')}` : ''}.json`, JSON.stringify({ systemId, apk: info.sha256, commit: info.commit, uncommittedChanges: info.uncommittedChanges, seen }, null, 1));
  console.log(JSON.stringify(seen));
}
