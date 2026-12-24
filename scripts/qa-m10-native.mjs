// 시험 전용: 전용 에뮬레이터(emulator-5580)의 개발 앱을 adb로 실제 조작한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = process.env.QA_M10_ROOT ?? 'D:/tmp/shoppingmall-m10-20261223';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.ok(c.customer.startsWith('qa+a0150110-'));

const passes = [];
const seen = {};
const adb = (...args) => execFileSync(adbPath, ['-s', device, ...args], { maxBuffer: 32e6 });
const shell = (...args) => adb('shell', ...args).toString('utf8');
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const proxy = async (mode) => (await fetch(`http://127.0.0.1:9095/__qa${mode === undefined ? '' : `?mode=${mode}`}`)).json();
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
      return { text: attributes.text, label: attributes['content-desc'], type: attributes.class, enabled: attributes.enabled === 'true',
        owner: attributes.package, left, top, right, bottom };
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
const shot = (name) => writeFileSync(`${evidence}/${name}.png`, adb('exec-out', 'screencap', '-p'));
const swipe = (from, to) => shell('input', 'swipe', '540', String(from), '540', String(to), '350');
const isButton = (label) => (node) => node.label === label && node.type !== 'android.widget.EditText';
const isField = (label) => (node) => node.label === label && node.type === 'android.widget.EditText';
/** 화면에 온전히 보일 때까지 아래로(못 찾으면 위로) 넘긴다. */
async function find(match, what, { missing = false, nth = 0 } = {}) {
  for (const [from, to] of [[1900, 1000], [1000, 1900]]) {
    let before = '';
    for (let step = 0; step < 14; step += 1) {
      const nodes = dump();
      const node = nodes.filter(match)[nth];
      if (node && node.bottom - node.top > 30 && node.bottom < 2340) return node;
      const now = JSON.stringify(nodes);
      if (now === before) break;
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
async function type(label, value, nth = 0) {
  const node = await find(isField(label), label, { nth });
  tap(node); await wait(250);
  shell('input', 'keyevent', 'KEYCODE_MOVE_END');
  if (node.text) { shell('input', 'keyevent', ...Array(node.text.length + 1).fill('KEYCODE_DEL')); await wait(node.text.length * 40); }
  if (value) shell('input', 'text', `'${value.replace(/ /g, '%s')}'`);
  await wait(300); await hideKeyboard();
  // 비밀번호는 가려져 나오므로 길이만 본다
  const typed = (await find(isField(label), label, { nth })).text;
  if (label !== '비밀번호' && typed !== value) console.log(`typed ${JSON.stringify(typed)}, wanted ${JSON.stringify(value)}`);
  assert.ok(label === '비밀번호' ? typed.length === value.length : typed === value, `${label} typed as intended`);
}
const enabled = async (label) => (await find(isButton(label), label)).enabled;
const submit = '취소·환불 요청 접수';
const choose = (id) => `발송 묶음 ${m.shipmentIds.indexOf(id) + 1} 취소·환불 선택`;
const [first, second] = m.shipmentIds;
/** 화면 전체를 넘기며 보이는 글자를 모은다. */
async function readAll() {
  for (let step = 0; step < 14; step += 1) { const now = JSON.stringify(dump()); swipe(800, 2100); await wait(400); if (JSON.stringify(dump()) === now) break; }
  const all = new Set(); let before = '';
  for (let step = 0; step < 16; step += 1) {
    const nodes = dump(); nodes.forEach(({ text }) => { if (text) all.add(text); });
    const now = JSON.stringify(nodes); if (now === before) break;
    before = now; swipe(1900, 1100); await wait(450);
  }
  return [...all].join('\n');
}
async function openOrder(id) {
  await press('주문·배송');
  await find(({ text }) => text === '본인 결제 완료 주문·배송', 'orders');
  // 목록에는 상품명·시각·금액만 나온다. 상세의 주문 번호가 맞을 때까지 하나씩 연다.
  await find(({ label }) => /원$/.test(label) && label.includes(' · '), 'order list');
  for (const node of dump().filter(({ label }) => /원$/.test(label) && label.includes(' · '))) {
    tap(node); await wait(500); await idle();
    if (says(dump(), `주문 번호 ${id}`)) return;
  }
  throw new Error(`no order ${id}`);
}
async function signIn() {
  await press('로그인');
  await type('이메일', c.customer);
  await type('비밀번호', c.password);
  const node = await until((nodes) => nodes.filter(isButton('구매자 로그인'))[0], 'login button');
  tap(node); await until((nodes) => nodes.some(isButton('로그아웃')), 'signed in');
  await idle();
}
const call = async (path, { cookie, body } = {}) => {
  const response = await fetch(`${api}${path}`, { method: body ? 'POST' : 'GET', headers: { connection: 'close', origin: 'http://127.0.0.1:9091',
    ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json', 'idempotency-key': randomUUID() } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}) });
  assert.ok(response.ok, `${path} ${response.status}`);
  return response;
};
const session = async (email, role) => (await call('/auth/login', { body: { email, password: c.password, role } })).headers.get('set-cookie').split(';')[0];
// 공유 PC가 순간 과부하면 DB 연결이 늦어 503이 난다. 세 번 이어서 정상일 때 시작한다.
for (let good = 0, tries = 0; good < 3; tries += 1) {
  assert.ok(tries < 60, 'api is ready');
  good = (await fetch(`${api}/ready`, { headers: { connection: 'close' } }).catch(() => ({}))).ok ? good + 1 : 0;
  await wait(1000);
}
const [customer, admin] = await Promise.all([session(c.customer, 'customer'), session(c.admin, 'admin')]);
const cases = async (id) => (await call(`/customer/checkout/orders/${id}/refund-cases`, { cookie: customer })).json();
const decide = async (id, body) => (await call(`/refunds/admin/cases/${id}/decision`, { cookie: admin, body })).json();

const steps = {
  // 1. 로그인 뒤 주문을 열면 출고 전 발송마다 환불 선택이 나온다
  async open() {
    await until((nodes) => nodes.some(isButton('로그인')), 'app start', 90000);
    await signIn();
    await openOrder(m.orderId);
    await find(isButton(choose(first)), 'first shipment'); await find(isButton(choose(second)), 'second shipment');
    seen.order = await readAll();
    assert.ok(seen.order.includes('M10 A 기본 3개') && seen.order.includes('55,000원'), seen.order);
    shot('order');
  },
  // 1-1. 제목은 상태 표시줄 아래에 있고, 자판이 열려도 입력칸이 보이며 접수 버튼까지 넘길 수 있다
  async keyboard() {
    await hideKeyboard();
    const bar = Number(shell('dumpsys', 'window').match(/type=statusBars frame=\[0,0\]\[\d+,(\d+)\]/)[1]);
    const title = dump().find(({ text }) => text === '어울몰');
    seen.header = { bar, title: title.top };
    assert.ok(title.top >= bar, 'title below the status bar');
    const openKeyboard = async (label) => {
      tap(await find(isField(label), label)); await wait(1500);
      const top = Number(shell('dumpsys', 'window').match(/type=ime frame=\[0,(\d+)\]\[\d+,\d+\] .*visible=true/)[1]);
      const field = dump().find(isField(label));
      return { top, bottom: field?.bottom };
    };
    await press(choose(first));
    seen.reason = await openKeyboard('취소 상세 사유'); shot('keyboard-reason');
    assert.ok(seen.reason.bottom <= seen.reason.top, 'reason stays above the keyboard');
    shell('input', 'text', 'typed'); await wait(300);
    shell('input', 'swipe', '540', String(seen.reason.top - 60), '540', String(seen.reason.top - 460), '350'); await wait(600);
    const button = dump().find(isButton(submit)); shot('keyboard-submit');
    seen.submit = { bottom: button?.bottom, top: seen.reason.top };
    assert.ok(button && button.bottom - button.top > 60 && button.bottom <= seen.reason.top, 'submit reachable with keyboard open');
    await hideKeyboard();
    await type('취소 상세 사유', '');
    await press('배송지·알림');
    seen.address = await openKeyboard('상세 주소'); shot('keyboard-address');
    assert.ok(seen.address.bottom <= seen.address.top, 'address stays above the keyboard');
    await hideKeyboard();
    await openOrder(m.orderId);
  },
  // 2. 수량·사유가 맞을 때만 접수 버튼이 열린다
  async validate() {
    await press(choose(first));
    assert.equal(await enabled(submit), false, 'nothing entered');
    await type('취소 상세 사유', 'M10 partial');
    seen.quantities = {};
    for (const value of ['0', '4', '1.5', '', '3', '1']) {
      await type('M10 A 기본 취소 수량', value);
      seen.quantities[value] = await enabled(submit);
    }
    assert.deepEqual(seen.quantities, { 0: false, 4: false, 1.5: false, '': false, 3: true, 1: true });
    await type('취소 상세 사유', '');
    assert.equal(await enabled(submit), false, 'reason required');
    await type('취소 상세 사유', 'M10 partial');
    assert.equal((await find(isField('M10 A 기본 취소 수량'), 'quantity')).text, '1');
    assert.equal(await enabled(submit), true, 'valid form');
    shot('form');
  },
  // 3. 서버는 받았는데 응답을 잃으면 입력을 잠그고, 같은 요청으로 다시 보내 1건만 남는다
  async lost() {
    await proxy('lost');
    await press(submit);
    await until((nodes) => says(nodes, '처리 결과가 불명확'), 'lost notice');
    await find(({ text }) => text.includes('같은 요청으로 재시도'), 'retry notice');
    assert.equal((await find(isField('M10 A 기본 취소 수량'), 'quantity')).enabled, false);
    assert.equal(await enabled(choose(second)), false);
    shot('lost');
    assert.equal((await cases(m.orderId)).length, 1);
    await proxy('');
    await press(submit);
    await until((nodes) => says(nodes, '요청 접수 · 환불 완료 아님'), 'accepted');
    const { posts } = await proxy();
    assert.equal(posts.length, 2); assert.equal(posts[0].attempt, posts[1].attempt); assert.deepEqual(posts[0].body, posts[1].body);
    const [found, ...rest] = await cases(m.orderId);
    assert.equal(rest.length, 0);
    assert.deepEqual([found.status, found.lines[0].quantity, found.totalRefundWon], ['REQUESTED', 1, 10000]);
    await find(({ text }) => text.includes('예상 환불액 10,000원'), 'estimate');
    shot('accepted');
  },
  // 4. 처리 중인 발송은 다시 접수할 수 없고, 다른 발송은 전체 취소로 접수된다
  async second() {
    await press(choose(first));
    await find(({ text }) => text.includes('기존 요청을 처리 중'), 'pending notice');
    assert.equal(await enabled(submit), false);
    await press(choose(second));
    // 품목 순서는 서버가 정하므로 상품 이름으로 입력칸을 고른다
    await type('M10 B 기본 취소 수량', '2'); await type('M10 C 기본 취소 수량', '1');
    shot('two-lines');
    await press('기타 사유');
    await find(({ text }) => text === '선택 사유: 기타', 'reason code');
    await type('취소 상세 사유', 'M10 whole shipment');
    await press(submit);
    await until((nodes) => says(nodes, '요청 접수 · 환불 완료 아님'), 'accepted');
    const found = (await cases(m.orderId)).find(({ shipmentOrderId }) => shipmentOrderId === second);
    assert.deepEqual([found.status, found.reasonCode, found.totalRefundWon], ['REQUESTED', 'other', 22000]);
    await find(({ text }) => text.includes('예상 환불액 22,000원'), 'whole estimate');
  },
  // 5. 담당자 처리 결과(승인·반려)가 새로고침 뒤 보이고, 반려된 발송은 다시 접수할 수 있다
  async decided() {
    const list = await cases(m.orderId);
    const one = list.find(({ shipmentOrderId }) => shipmentOrderId === first);
    const two = list.find(({ shipmentOrderId }) => shipmentOrderId === second);
    await decide(one.id, { decision: 'approve', reason: 'M10 approve', preShipmentConfirmed: true, preShipmentEvidence: 'ADMIN_CONFIRMED_NOT_DISPATCHED',
      lines: one.lines.map(({ optionId }) => ({ optionId, restockMode: 'none' })) });
    await decide(two.id, { decision: 'reject', reason: 'M10 reject', preShipmentConfirmed: false, lines: [] });
    await press('환불 내역 새로고침');
    await find(({ text }) => text.includes('환불 완료 · 10,000원'), 'refunded amount');
    seen.history = await readAll();
    assert.doesNotMatch(seen.history, /REQUESTED|APPROVED|PROCESSING|REFUNDED|REJECTED|PAID|READY|DELAYED|\dT\d\d:/);
    assert.ok(seen.history.includes('반려되어 환불된 금액이 없습니다') && !seen.history.includes('확정 환불액 0원'));
    for (const item of await cases(m.orderId)) for (const { toStatus, createdAt } of item.history) {
      const line = `${{ REQUESTED: '요청 접수', APPROVED: '환불 승인', PROCESSING: '환불 처리 중', REFUNDED: '환불 완료', REJECTED: '요청 반려' }[toStatus]} · ${
        new Date(createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`;
      assert.ok(seen.history.includes(line), line);
    }
    shot('decided');
  },
  // 5-1. 1개를 환불한 발송은 남은 2개까지만 접수된다. 앱을 거치지 않은 초과 요청도 서버가 저장하지 않는다
  async over() {
    await press(choose(first));
    await find(({ text }) => text === 'M10 A 기본 취소 가능 2개', 'remaining quantity');
    await type('취소 상세 사유', 'M10 over');
    await type('M10 A 기본 취소 수량', '3');
    assert.equal(await enabled(submit), false, 'more than what is left');
    await type('M10 A 기본 취소 수량', '2');
    assert.equal(await enabled(submit), true, 'exactly what is left');
    shot('over');
    const before = await cases(m.orderId);
    const line = before.find(({ shipmentOrderId }) => shipmentOrderId === first).lines[0];
    const direct = await fetch(`${api}/customer/checkout/orders/${m.orderId}/refund-cases`, { method: 'POST',
      headers: { connection: 'close', origin: 'http://127.0.0.1:9091', cookie: customer, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ shipmentOrderId: first, lines: [{ optionId: line.optionId, quantity: 3 }], reasonCode: 'customer_request', reason: 'M10 over direct' }) });
    seen.overStatus = direct.status;
    assert.equal(direct.status, 409);
    assert.equal((await cases(m.orderId)).length, before.length);
  },
  // 5-2. 반려된 발송은 다시 접수할 수 있다
  async again() {
    await press(choose(second));
    await type('M10 B 기본 취소 수량', '1'); await type('취소 상세 사유', 'M10 again');
    await press(submit);
    await until((nodes) => says(nodes, '요청 접수 · 환불 완료 아님'), 'request again');
    assert.equal((await cases(m.orderId)).filter(({ shipmentOrderId }) => shipmentOrderId === second).length, 2);
  },
  // 6. 내역 조회 실패: 안내하고, 성공할 때까지 접수를 막는다
  async failure() {
    await proxy('503');
    await press('환불 내역 새로고침');
    seen.failed = (await until((nodes) => nodes.find(({ text }) => text.includes('서버 기능')), '503 notice')).text;
    assert.equal(await enabled(choose(first)), false);
    seen.afterFailure = await readAll();
    shot('history-failed');
    await proxy('');
    await press('환불 내역 새로고침');
    await find(({ text }) => text.includes('환불 완료 · 10,000원'), 'history returns');
  },
  // 7. 출고 뒤·출고 지연·남의 번호
  async others() {
    await openOrder(m.shipped);
    assert.equal(await find(({ label }) => label.endsWith('취소·환불 선택'), 'shipped', { missing: true }), undefined);
    await find(({ text }) => text === '출고 상태 출고 완료', 'shipped label');
    await find(({ text }) => text.includes('클레임 경로'), 'claim guidance');
    await openOrder(m.delayed);
    await find(({ label }) => label.endsWith('취소·환불 선택'), 'delayed can cancel');
    await type('본인 주문 번호', randomUUID());
    await press('주문·배송 조회');
    await until((nodes) => says(nodes, '대상을 찾을 수 없거나'), 'unknown order');
  },
  // 8. 앱을 껐다 켜도 로그인과 요청 내역이 남아 있다
  async restart() {
    shell('am', 'force-stop', app);
    shell('monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
    await until((nodes) => nodes.some(isButton('로그아웃')), 'restored session', 60000);
    await openOrder(m.orderId);
    await find(({ text }) => text.includes('환불 완료 · 10,000원'), 'saved history');
    await press(choose(second));
    await find(({ text }) => text.includes('기존 요청을 처리 중'), 'pending after restart');
  },
  // 9. 세션 만료면 환불 내용이 화면에서 사라지고 로그인으로 간다
  async expired() {
    await proxy('401');
    await press('환불 내역 새로고침');
    await until((nodes) => nodes.some(isButton('구매자 로그인')), 'login screen');
    assert.equal(says(dump(), 'M10'), false);
    shot('expired');
    await proxy('');
  },
};

const wanted = process.argv.slice(2);
for (const [name, step] of Object.entries(steps)) {
  if (wanted.length && !wanted.includes(name)) continue;
  const started = Date.now();
  await step(); passes.push(name);
  console.log(`ok ${name} ${Math.round((Date.now() - started) / 1000)}s`);
}
writeFileSync(`${evidence}/result${wanted.length ? `-${wanted[0]}` : ''}.json`, JSON.stringify({ systemId: m.systemId, passes, seen }, null, 1));
console.log(`M10_NATIVE_PASS=${passes.length} ${JSON.stringify(seen, null, 1)}`);
