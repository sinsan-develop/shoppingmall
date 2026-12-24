// 시험 전용: 전용 에뮬레이터(emulator-5580)의 개발 앱을 adb로 실제 조작한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';

const root = process.env.QA_M11_ROOT ?? 'D:/tmp/shoppingmall-m11-20261223';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.ok(c.customer.startsWith('qa+a0150111-'));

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
    let before = ''; let still = 0;
    for (let step = 0; step < 16; step += 1) {
      const nodes = dump();
      const node = nodes.filter(match)[nth];
      if (node && node.bottom - node.top > 30 && node.bottom < 2340) return node;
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
async function type(label, value, nth = 0) {
  const node = await find(isField(label), label, { nth });
  tap(node); await wait(250);
  shell('input', 'keyevent', 'KEYCODE_MOVE_END');
  if (node.text) { shell('input', 'keyevent', ...Array(node.text.length + 1).fill('KEYCODE_DEL')); await wait(node.text.length * 40); }
  // 바쁜 PC에서는 글자가 늦게 들어온다. 나눠 넣고, 들어온 것을 본 뒤에 이어 간다.
  for (let at = 0; at < value.length; at += 16) {
    shell('input', 'text', `'${value.slice(at, at + 16).replace(/ /g, '%s')}'`);
    const wantedLength = Math.min(at + 16, value.length);
    await until((nodes) => nodes.some((now) => isField(label)(now) && now.text.length === wantedLength), `${label} typed`, 20000);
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
  for (let step = 0; step < 14; step += 1) { const now = JSON.stringify(dump()); swipe(800, 2100); await wait(400); if (JSON.stringify(dump()) === now) break; }
  const all = new Set(); let before = ''; let still = 0;
  for (let step = 0; step < 18; step += 1) {
    const nodes = dump(); nodes.forEach(({ text }) => { if (text) all.add(text); });
    const now = JSON.stringify(nodes); still = now === before ? still + 1 : 0; if (still === 2) break;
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
const customer = await session(c.customer, 'customer'); const admin = await session(c.admin, 'admin');
const seller = await session(c.seller, 'seller'); const sellerB = await session(c.sellerB, 'seller');
const get = async (path, cookie) => (await call(path, { cookie })).json();
const post = async (path, cookie, body) => (await call(path, { cookie, body })).json();
const status = async (path, cookie, body) => (await request(`${api}${path}`, { method: 'POST', headers: { connection: 'close',
  origin: 'http://127.0.0.1:9091', cookie, 'content-type': 'application/json', 'idempotency-key': randomUUID() }, body: JSON.stringify(body) })).status;
const claims = async () => (await get('/customer/support/claims?limit=50', customer)).items;
const orderLines = async () => (await get(`/customer/checkout/orders/${m.orderId}`, customer)).shipments
  .flatMap((shipment) => shipment.lines.map((line) => ({ ...line, shipmentId: shipment.id })));
const confirmationOf = ({ shipmentId, optionId }) => get(`/customer/support/confirmations/${shipmentId}/${optionId}`, customer);
const chooser = ({ label, type: kind }) => label.endsWith(' 구매확정·리뷰·클레임') && kind !== 'android.widget.EditText';
async function choose(name) {
  await idle();
  tap(await find(isButton(`${name} 기본 구매확정·리뷰·클레임`), name)); await wait(500); await idle();
  await find(({ text }) => text.startsWith(`${name} 기본 · 결제 수량`), `${name} form`);
  return (await orderLines()).find(({ productName }) => productName === name);
}
/** 응답을 잃게 한 뒤 다시 눌러 같은 요청 번호로 한 번만 처리되는지 본다. */
async function loseThenRetry(path, label, done) {
  await proxy('lost', path);
  await press(label);
  await until((nodes) => says(nodes, '처리 결과가 불명확'), `${label} lost`);
  shot(`lost-${path.split('/').at(-1)}`);
  await proxy('');
  await press(label);
  await until((nodes) => done(nodes), `${label} retried`);
  const { posts } = await proxy();
  assert.equal(posts.length, 2); assert.equal(posts[0].attempt, posts[1].attempt); assert.deepEqual(posts[0].body, posts[1].body);
}
function png(width, height, noise) {
  const chunk = (name, data) => {
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
    const named = Buffer.concat([Buffer.from(name), data]); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(named));
    return Buffer.concat([size, named, sum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = noise ? randomBytes((width * 3 + 1) * height) : Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const at = y * (width * 3 + 1); rows[at] = 0;
    if (!noise) for (let x = 0; x < width; x += 1) { rows[at + 1 + x * 3] = 200; rows[at + 2 + x * 3] = (x * 255 / width) | 0; rows[at + 3 + x * 3] = (y * 255 / height) | 0; }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: noise ? 0 : 9 })), chunk('IEND', Buffer.alloc(0))]);
}
async function pick(button, name) {
  await press(button).catch((error) => { if (!String(error).includes('timeout: idle')) throw error; });
  const file = await until((nodes) => nodes.some(({ owner }) => owner.includes('documentsui')) && nodes.find(({ text, label }) => text === name || label.startsWith(`${name}, `)), `${name} in picker`);
  tap(file); await until((nodes) => nodes.some(({ owner }) => owner === app), 'back in app'); await idle();
}
async function keyboardOver(label) {
  tap(await find(isField(label), label)); await wait(1500);
  const top = Number(shell('dumpsys', 'window').match(/type=ime frame=\[0,(\d+)\]\[\d+,\d+\] .*visible=true/)[1]);
  const bottom = dump().find(isField(label))?.bottom; shot(`keyboard-${label.replace(/ /g, '-')}`);
  await hideKeyboard();
  assert.ok(bottom <= top, `${label} above keyboard`);
  return { bottom, top };
}
/** 로그인과 주문 화면을 어느 상태에서든 다시 만든다. */
async function enter() {
  await until((nodes) => nodes.some(({ label }) => ['로그인', '구매자 로그인', '로그아웃'].includes(label)), 'app', 90000);
  if (!dump().some(isButton('로그아웃'))) await signIn();
  await openOrder(m.orderId); await choose('M11 A');
}
const claimRow = ({ productName, kind, status, createdAt }) => `${productName} 기본 · ${{ CLAIM: '일반 클레임', RETURN: '반품', EXCHANGE: '교환' }[kind]} · ${
  { REQUESTED: '접수됨', SELLER_REPLIED: '판매자 답변', REFUNDED: '환불 완료', REJECTED: '반려' }[status]} · ${
  new Date(createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`;
const openClaim = async (id) => {
  const label = claimRow((await claims()).find((item) => item.id === id));
  await press('내 클레임 조회');
  tap(await find(isButton(label), label)); await wait(500); await idle();
};
const raw = /\b(CLAIM|PASS|EVIDENCE_ADDED|RETURN|EXCHANGE|PENDING|PUBLISHED|HIDDEN|REQUESTED|SELLER_REPLIED|REFUNDED|REJECTED|APPROVED|damaged|quality_issue|CREATED|customer|seller|admin)\b|\d\dT\d\d:/;
const rawLines = (text) => text.split('\n').filter((line) => raw.test(line.replace(/M11 [a-z ]+/, '')));

const steps = {
  // 0. 1개를 출고 전에 환불하고, 판매자 두 명이 실제 출고 처리를 한다
  async prepare() {
    const [a] = (await orderLines()).filter(({ productName }) => productName === 'M11 A');
    if ((await get(`/customer/checkout/orders/${m.orderId}/refund-cases`, customer)).length === 0) {
      const made = await post(`/customer/checkout/orders/${m.orderId}/refund-cases`, customer, { shipmentOrderId: a.shipmentId,
        lines: [{ optionId: a.optionId, quantity: 1 }], reasonCode: 'customer_request', reason: 'M11 before shipping' });
      await post(`/refunds/admin/cases/${made.id}/decision`, admin, { decision: 'approve', reason: 'M11 approve', preShipmentConfirmed: true,
        preShipmentEvidence: 'ADMIN_CONFIRMED_NOT_DISPATCHED', lines: [{ optionId: a.optionId, restockMode: 'none' }] });
    }
    for (const [index, id] of m.shipmentIds.entries()) {
      const cookie = [seller, sellerB][index]; const path = `/fulfillment/seller/shipments/${id}`;
      for (const next of [{ targetStatus: 'PACKING' }, { targetStatus: 'SHIPPED', carrierCode: 'hanjin', trackingNumber: `11000000000${index}` }]) {
        const now = await get(path, cookie);
        if (now.status === 'SHIPPED' || now.status === next.targetStatus) continue;
        await post(`${path}/transitions`, cookie, { ...next, expectedVersion: now.version });
      }
    }
    writeFileSync(`${evidence}/m11.png`, png(600, 400)); writeFileSync(`${evidence}/m11-big.png`, png(1500, 1300, true));
    for (const name of ['m11.png', 'm11-big.png']) {
      adb('push', `${evidence}/${name}`, `/sdcard/Download/${name}`);
      shell('am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file:///sdcard/Download/${name}`);
    }
  },
  // 1. 출고 전 주문에는 단추가 없고, 출고된 주문에는 품목마다 나온다
  async open() {
    await until((nodes) => nodes.some(isButton('로그인')) || nodes.some(isButton('로그아웃')), 'app start', 90000);
    if (dump().some(isButton('로그인'))) await signIn();
    await openOrder(m.ready);
    assert.equal(await find(chooser, 'not shipped', { missing: true }), undefined);
    await openOrder(m.orderId);
    await find(chooser, 'support buttons');
    seen.order = await readAll();
    const labels = new Set(); for (const node of dump()) if (chooser(node)) labels.add(node.label);
    assert.deepEqual([...labels].sort(), ['A', 'B', 'C'].map((name) => `M11 ${name} 기본 구매확정·리뷰·클레임`));
    shot('order');
  },
  // 2. 수령을 확인해야 구매확정이 열리고, 응답을 잃어도 한 번만 확정된다
  async confirm() {
    const line = await choose('M11 A');
    assert.equal(await enabled('구매확정'), false);
    assert.equal(await find(isField('리뷰 내용'), 'no review yet', { missing: true }), undefined);
    await press('상품 수령 확인');
    assert.equal(await enabled('구매확정'), true);
    await loseThenRetry('/confirmations', '구매확정', (nodes) => nodes.some(({ text }) => text.startsWith('구매확정 완료')));
    assert.ok((await confirmationOf(line)).id);
    shot('confirmed');
  },
  // 3. 별점 1~5와 내용이 있어야 저장되고, 응답을 잃어도 리뷰는 하나다. 수정하면 다시 심사 대기
  async review() {
    assert.equal(await enabled('리뷰 저장'), false, 'text required');
    await type('리뷰 내용', 'M11 review');
    seen.ratings = {};
    for (const value of ['0', '6', '2.5', '', '4']) { await type('리뷰 별점', value); seen.ratings[value] = await enabled('리뷰 저장'); }
    assert.deepEqual(seen.ratings, { 0: false, 6: false, 2.5: false, '': false, 4: true });
    seen.reviewKeyboard = await keyboardOver('리뷰 내용');
    await loseThenRetry('/reviews', '리뷰 저장', () => dump().some(({ text }) => text.startsWith('내 리뷰 ')) || says(dump(), '리뷰 상태'));
    const [a] = (await orderLines()).filter(({ productName }) => productName === 'M11 A');
    const { reviewId } = await confirmationOf(a);
    await type('리뷰 별점', '5'); await type('리뷰 내용', 'M11 review edited');
    await press('리뷰 저장'); await idle();
    const saved = await get(`/customer/support/reviews/${reviewId}`, customer);
    assert.deepEqual([saved.rating, saved.body, saved.status], [5, 'M11 review edited', 'PENDING']);
    shot('review');
  },
  // 4. 휴대폰 파일 선택: 취소, 5MiB 초과 거부, 정상 선택과 응답 유실 뒤 재시도로 1장만 저장
  async photo() {
    await press('리뷰 사진 선택').catch(() => {});
    await until((nodes) => nodes.some(({ owner }) => owner.includes('documentsui')), 'picker'); shot('picker');
    shell('input', 'keyevent', 'KEYCODE_BACK');
    await find(({ text }) => text === '파일 선택을 취소했습니다.', 'cancelled');
    await pick('리뷰 사진 선택', 'm11-big.png');
    seen.tooBig = dump().find(({ text }) => /5MiB까지 올릴 수 있습니다/.test(text))?.text;
    assert.ok(seen.tooBig, 'too big refused'); assert.equal(await enabled('리뷰 사진 업로드'), false);
    await pick('리뷰 사진 선택', 'm11.png');
    await find(({ text }) => text.startsWith('선택한 파일 m11.png'), 'selected');
    await loseThenRetry('/images', '리뷰 사진 업로드', (nodes) => nodes.some(({ text }) => text.startsWith('서버 첨부')) || says(nodes, '서버 첨부 접수'));
    await find(({ text }) => text === '서버 첨부 1건', 'one photo');
    const [a] = (await orderLines()).filter(({ productName }) => productName === 'M11 A');
    const { reviewId } = await confirmationOf(a);
    assert.equal((await get(`/customer/support/reviews/${reviewId}`, customer)).images.length, 1);
    await find(({ label, type: kind }) => label.startsWith('리뷰 사진 ') && kind.includes('Image'), 'preview'); await wait(1500); shot('review-photo');
  },
  // 5. 관리자 공개·숨김이 다시 열면 보이고, 숨겨진 리뷰는 고칠 수 없다
  async moderation() {
    const [a] = (await orderLines()).filter(({ productName }) => productName === 'M11 A');
    const { reviewId } = await confirmationOf(a);
    const { version, status } = await get(`/admin/support/reviews/${reviewId}`, admin);
    if (status !== 'HIDDEN') {
      if (status === 'PENDING') await post(`/admin/support/reviews/${reviewId}/approve`, admin, { version });
      await choose('M11 A');
      await find(({ text }) => text === '내 리뷰 공개됨 · M11 review edited', 'published');
      await post(`/admin/support/reviews/${reviewId}/hide`, admin, { reason: 'M11 hide reason' });
    }
    await choose('M11 A');
    await find(({ text }) => text === '내 리뷰 숨김 · M11 review edited', 'hidden');
    const screen = await readAll();
    assert.ok(screen.includes('운영자가 숨긴 리뷰입니다') && screen.includes('숨긴 이유 M11 hide reason'));
    for (const label of ['리뷰 저장', '리뷰 사진 선택', '리뷰 사진 업로드']) assert.ok(!screen.split('\n').includes(label), label);
    assert.ok(screen.includes('사진 1 · 확인됨')); assert.deepEqual(rawLines(screen), []);
    await find(({ text }) => text.startsWith('숨긴 이유') || text.includes('숨긴 이유'), 'reason');
    shot('hidden');
  },
  // 6. 클레임: 수량·사유 검사, 남은 수량 초과, 응답 유실 뒤 1건
  async claim() {
    await press('반품 요청'); await press('파손 사유');
    assert.equal(await enabled('클레임 접수'), false, 'reason required');
    await type('클레임 상세 사유', 'M11 return');
    await find(({ text }) => text === '클레임 가능 수량 2개', 'what is left');
    seen.claimQuantities = {};
    for (const value of ['0', '3', '1.5', '', '2']) { await type('클레임 수량', value); seen.claimQuantities[value] = await enabled('클레임 접수'); }
    assert.deepEqual(seen.claimQuantities, { 0: false, 3: false, 1.5: false, '': false, 2: true });
    // 화면을 연 뒤 다른 곳에서 1개가 먼저 접수된 상황: 이유를 알려 주고, 다시 고르면 남은 수량이 맞는다
    const [line] = (await orderLines()).filter(({ productName }) => productName === 'M11 A');
    const other = await post('/customer/support/claims', customer, { orderId: m.orderId, shipmentOrderId: line.shipmentId, optionId: line.optionId,
      kind: 'CLAIM', reasonCode: 'other', reason: 'M11 page elsewhere', quantity: 1 });
    await press('클레임 접수');
    await until((nodes) => says(nodes, '접수할 수 있는 수량이나 주문 상태가 달라졌습니다'), 'conflict reason'); shot('over-claim');
    assert.equal((await claims()).length, 1);
    await choose('M11 A'); await find(({ text }) => text === '클레임 가능 수량 1개', 'refreshed');
    const { version } = await get(`/admin/support/claims/${other.id}`, admin);
    await post(`/admin/support/claims/${other.id}/decision`, admin, { decision: 'reject', reason: 'M11 elsewhere', version });
    await choose('M11 A'); await find(({ text }) => text === '클레임 가능 수량 2개', 'released');
    await press('반품 요청'); await press('파손 사유'); await type('클레임 상세 사유', 'M11 return');
    seen.claimKeyboard = await keyboardOver('클레임 상세 사유');
    await type('클레임 수량', '1');
    await loseThenRetry('/claims', '클레임 접수', () => dump().some(({ text }) => text.startsWith('클레임 접수 ·')) || dump().some(({ label }) => label === '클레임 증빙 선택') || !says(dump(), '처리 결과가 불명확'));
    const [made, ...rest] = await claims(); assert.equal(rest.length, 1);
    await find(({ text }) => text === '클레임 가능 수량 1개', 'one left');
    assert.deepEqual([made.kind, made.status], ['RETURN', 'REQUESTED']);
    await pick('클레임 증빙 선택', 'm11.png');
    await press('클레임 증빙 업로드');
    await find(({ text }) => text === '서버 첨부 1건', 'evidence saved');
    assert.equal((await get(`/customer/support/claims/${made.id}`, customer)).evidence.length, 1);
    const screen = await readAll(); assert.deepEqual(rawLines(screen), []);
    assert.ok(screen.includes('M11 A 기본 · 반품 1개 · 파손 · M11 return')); shot('claim');
  },
  // 7. 판매자 답변, 관리자 승인(모의 환불)과 반려가 앱에 보인다
  async decided() {
    const first = (await claims()).find(({ kind }) => kind === 'RETURN');
    if (first.status === 'REQUESTED') {
      await post(`/seller/support/claims/${first.id}/replies`, seller, { body: 'M11 seller answer' });
      await openClaim(first.id);
      await find(({ text }) => text.includes('M11 seller answer'), 'seller answer');
      const { version } = await get(`/admin/support/claims/${first.id}`, admin);
      await post(`/admin/support/claims/${first.id}/decision`, admin, { decision: 'approve', reason: 'M11 approve reason', version });
    }
    await openClaim(first.id);
    await find(({ text }) => text.includes('M11 approve reason'), 'approve reason');
    await find(({ text }) => text.includes('새 증빙을 첨부할 수 없습니다'), 'evidence closed');
    seen.approved = await readAll(); shot('claim-approved');
    assert.deepEqual(rawLines(seen.approved), []); assert.ok(seen.approved.includes('판매자 · M11 seller answer'));
    await choose('M11 A');
    await press('교환 요청'); await press('단순 변심 사유'); await type('클레임 상세 사유', 'M11 exchange'); await press('클레임 접수');
    const second = (await claims()).find(({ kind }) => kind === 'EXCHANGE'); assert.ok(second);
    const now = await get(`/admin/support/claims/${second.id}`, admin);
    await post(`/admin/support/claims/${second.id}/decision`, admin, { decision: 'reject', reason: 'M11 reject reason', version: now.version });
    await openClaim(second.id);
    await find(({ text }) => text.includes('M11 reject reason'), 'reject reason'); shot('claim-rejected');
  },
  // 8. 20건이 넘는 내역은 더 보기로 이어진다
  async history() {
    const [b] = (await orderLines()).filter(({ productName }) => productName === 'M11 B');
    for (let n = (await claims()).length; n < 24; n += 1) await post('/customer/support/claims', customer, { orderId: m.orderId, shipmentOrderId: b.shipmentId,
      optionId: b.optionId, kind: 'CLAIM', reasonCode: 'quality_issue', reason: `M11 page ${n}`, quantity: 1 });
    const all = await claims(); assert.equal(all.length, 24);
    await press('내 클레임 조회');
    await press('클레임 더 보기');
    await find(isButton(claimRow(all.at(-1))), 'oldest claim');
    assert.equal(await find(isButton('클레임 더 보기'), 'no more', { missing: true }), undefined);
  },
  // 9. 장애·앱 재시작·세션 만료
  async failure() {
    await enter();
    await proxy('503', '/claims');
    await press('내 클레임 조회');
    seen.failed = (await until((nodes) => nodes.find(({ text }) => text.includes('서버 기능')), '503 notice')).text;
    await proxy('');
    shell('am', 'force-stop', app); shell('monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
    await until((nodes) => nodes.some(isButton('로그아웃')), 'restored session', 60000);
    await openOrder(m.orderId); await choose('M11 A');
    await find(({ text }) => text.startsWith('구매확정 완료'), 'confirmation kept');
    await proxy('401', '/claims');
    await press('내 클레임 조회');
    await until((nodes) => nodes.some(isButton('구매자 로그인')), 'login screen');
    assert.equal(says(dump(), 'M11'), false); await proxy('');
  },
  // 10. 다른 역할·다른 주문의 품목은 서버가 거절한다
  async guards() {
    const [a] = (await orderLines()).filter(({ productName }) => productName === 'M11 A');
    const body = { orderId: m.orderId, shipmentOrderId: a.shipmentId, optionId: a.optionId };
    seen.guards = { sellerConfirm: await status('/customer/support/confirmations', seller, body),
      wrongOrder: await status('/customer/support/confirmations', customer, { ...body, orderId: m.shipped }),
      again: await status('/customer/support/confirmations', customer, body),
      overClaim: await status('/customer/support/claims', customer, { ...body, kind: 'CLAIM', reasonCode: 'other', reason: 'M11 guard', quantity: 3 }) };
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
console.log(`M11_NATIVE_PASS=${passes.length} ${JSON.stringify(seen, null, 1)}`);
