// R6(시험 전용): 전용 에뮬레이터(emulator-5580)의 개발 앱에서 웹과 같은 계정으로 주문·결제하고 웹 주문을 본다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const root = 'D:/tmp/shoppingmall-n09-20261225';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const { customer } = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
const sql = (text) => execFileSync('ssh', ['WSL-server', 'docker exec -i shoppingmall-n09-20261225-pg psql -v ON_ERROR_STOP=1 -U postgres -d shoppingmall_n09_rehearsal -qAt'], { input: text }).toString().trim();
assert.notEqual(sql('SELECT system_identifier FROM pg_control_system();'), '7622490131194466339');

const seen = {};
const adb = (...args) => execFileSync(adbPath, ['-s', device, ...args], { maxBuffer: 32e6 });
const shell = (...args) => adb('shell', ...args).toString('utf8');
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const unescape = (value) => value.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
function dump() {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    let xml = '';
    try { xml = adb('exec-out', 'uiautomator', 'dump', '/dev/tty').toString('utf8'); } catch { shell('sleep', '2'); continue; }
    if (!xml.includes('<hierarchy')) continue;
    // 느린 에뮬레이터에서 시스템이 띄우는 '응답 없음' 창은 기다리기를 고른다
    const slow = xml.includes("isn't responding") || xml.includes('isn&apos;t responding') ? /text="Wait"[^>]*bounds="\[(\d+),(\d+)\]/.exec(xml) : null;
    if (slow) { shell('input', 'tap', String(Number(slow[1]) + 20), String(Number(slow[2]) + 20)); shell('sleep', '3'); continue; }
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
const shot = (name) => writeFileSync(`${evidence}/r6-${name}.png`, adb('exec-out', 'screencap', '-p'));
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
const see = async (part) => { await find((node) => node.owner === app && (node.text.includes(part) || node.label.includes(part)), part); };

const last = () => sql("SELECT status||' '||payable_won FROM checkout_orders ORDER BY created_at DESC LIMIT 1");

const steps = {
  async login() {
    await until((nodes) => nodes.some(({ label }) => ['로그인', '로그아웃'].includes(label)), 'app', 60000);
    if (dump().some(isButton('로그아웃'))) return;
    await press('로그인'); await type('이메일', customer.email); await type('비밀번호', customer.password);
    tap(await until((nodes) => nodes.find(isButton('구매자 로그인')), 'login button')); await until((nodes) => nodes.some(isButton('로그아웃')), 'signed in', 60000); await idle(); shot('login');
  },
  async weborder() {
    await press('주문·배송'); const [won] = sql('SELECT payable_won FROM checkout_orders ORDER BY created_at LIMIT 1').split('\n');
    const entry = await find((node) => node.type !== 'android.widget.EditText' && node.label.includes(`${Number(won).toLocaleString('ko-KR')}원`), 'web order'); seen.orderLabel = entry.label; tap(entry); await wait(500); await idle();
    await see('햇살 사과 3kg 2개'); await see('출고 상태 출고 준비'); shot('web-order');
  },
  // 웹에서 결제한 상품은 장바구니에서 빠지고, 앱에서 담은 상품만 주문된다
  async order() {
    await press('상품'); await press('들녘 쌀 상세'); await press('10kg 담기'); await press('장바구니'); shot('cart'); await press('재고 예약'); await see('예약'); shot('reserved');
    const address = await find((node) => node.type !== 'android.widget.EditText' && node.label.includes('집 (기본)'), 'address'); if (!address.label.startsWith('선택됨')) { tap(address); await wait(400); }
    await press('주문 생성'); await see('주문 번호'); seen.created = last(); assert.equal(seen.created, `PENDING_PAYMENT ${process.env.N09_WON ?? 37500}`);
  },
  async pay() {
    if (!dump().some(({ text }) => text.startsWith('주문 결제 대기'))) await press('장바구니');
    await press('모의 결제 승인'); await until(() => last().startsWith('PAID'), 'paid'); await idle(); shot('paid'); assert.equal(sql('SELECT count(*) FROM customer_cart_items'), '0');
    await press('장바구니'); await see('장바구니가 비어 있습니다'); shot('cart-empty'); seen.stock = sql("SELECT o.name||'='||i.on_hand_quantity FROM inventory_levels i JOIN product_options o ON o.id=i.option_id ORDER BY 1");
    await press('주문·배송'); await find((node) => node.label.includes(`${Number(last().split(' ')[1]).toLocaleString('ko-KR')}원`), 'app order'); shot('orders');
  },
};
for (const [name, step] of Object.entries(steps)) {
  if (process.env.N09_ONLY && !process.env.N09_ONLY.split(',').includes(name)) continue;
  const begun = Date.now(); let error;
  try { await step(); } catch (failure) { error = failure; }
  appendFileSync(`${evidence}/results.jsonl`, `${JSON.stringify({ name: 'r6', title: name, ok: !error, seconds: Math.round((Date.now() - begun) / 1000), error: error?.message.slice(0, 300) })}\n`);
  console.log(error ? `FAIL ${name}: ${error.message.slice(0, 1500)}` : `ok ${name}`, Math.round((Date.now() - begun) / 1000)); if (error) { process.exitCode = 1; break; }
}
console.log(JSON.stringify(seen));
