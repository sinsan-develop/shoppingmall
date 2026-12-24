// 시험 전용: 전용 에뮬레이터(emulator-5580)의 개발 앱을 adb로 실제 조작한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = process.env.QA_M13_ROOT ?? 'D:/tmp/shoppingmall-m13fix-20261224';
const evidence = `${root}/evidence`;
const adbPath = `${process.env.LOCALAPPDATA}/Android/Sdk/platform-tools/adb.exe`;
const device = 'emulator-5580';
const app = 'kr.owool.mall.dev';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(readFileSync(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.ok(c.customer.startsWith('qa+a0150113-'));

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
const customer = await session(c.customer, 'customer'); const other = await session(c.other, 'customer'); const admin = await session(c.admin, 'admin');
const sellers = []; for (const email of c.sellers) sellers.push(await session(email, 'seller'));
const get = async (path, cookie) => (await call(path, { cookie })).json();
const post = async (path, cookie, body) => (await call(path, { cookie, body })).json();
const status = async (method, path, cookie, body) => (await request(`${api}${path}`, { method, headers: { connection: 'close',
  origin: 'http://127.0.0.1:9091', ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })).status;
/** 판매자·관리자 화면이 쓰는 실제 기능이 없는 두 상태(비공개, 알림 처리됨)만 격리 DB에서 직접 만든다. */
const sql = (text) => execFileSync('ssh', ['WSL-server', `docker exec -i ${process.env.QA_M13_NAME ?? 'shoppingmall-m13fix-20261224'}-pg psql -v ON_ERROR_STOP=1 -U postgres -d ${m.database} -At`], { input: text }).toString().trim();
const [A, B, C] = m.products.map((product, index) => ({ ...product, seller: sellers[index] }));
const favorites = () => get('/customer/favorites', customer);
const restocks = () => get('/customer/restock-subscriptions', customer);
async function stock(product, quantity) {
  const { requestId } = await post(`/catalog/seller/options/${product.optionId}/stock`, product.seller, { quantity });
  if (requestId) await post(`/catalog/admin/stock-requests/${requestId}/approve`, admin, {});
}
async function openProduct(product) {
  await press('상품'); await press(`${product.title} 상세`);
  await find(isField('담을 수량'), 'product page');
}
async function engagement() {
  await press('찜·재입고');
  await find(({ text }) => text === '내 찜 상품', 'engagement');
}
/** 모든 옵션이 품절된 상품은 상품 목록에서 빠지므로 찜 목록에서 연다. */
async function openFavorite(product) {
  await engagement(); await press(`${product.title} 상세`);
  await find(isField('담을 수량'), 'product page');
}
const notice = async (part) => (await until((nodes) => nodes.find(({ text }) => text.includes(part)), part)).text;
const lines = async () => (await readAll()).split('\n');
/** 화면의 모든 글자를 위에서 아래 순서로, 같은 글자도 각각 센다. */
async function cards(match) {
  const found = [];
  await find(({ text }) => text === '내 찜 상품', 'top');
  let before = '';
  for (let step = 0; step < 14; step += 1) {
    const nodes = dump(); const now = JSON.stringify(nodes); if (now === before) break;
    before = now; found.push(nodes.filter((node) => match(node) && node.bottom - node.top > 30)); swipe(1700, 1300); await wait(500);
  }
  return Math.max(...found.map(({ length }) => length));
}
const start = async () => {
  await until((nodes) => nodes.some(({ label }) => ['로그인', '구매자 로그인', '로그아웃'].includes(label)), 'app', 90000);
  if (!dump().some(isButton('로그아웃'))) await signIn();
};

const steps = {
  // 1. 로그인 전에는 막히고, 처음 고객은 빈 안내를 본다
  async empty() {
    await until((nodes) => nodes.some(isButton('로그인')), 'signed out app', 90000);
    await press('찜·재입고'); seen.loginNotice = await notice('로그인 후 이용');
    await signIn(); await engagement();
    const all = await lines();
    assert.ok(all.includes('찜한 상품이 없습니다.') && all.includes('재입고 신청이 없습니다.')); shot('empty');
  },
  // 2. 상품 화면에서 세 상품을 찜한다. 저장된 상태가 보이고 그 자리에서 해제된다
  async favorite() {
    await start();
    for (const product of [A, B, C]) {
      await openProduct(product); await press('찜 추가'); await notice('찜에 저장했습니다');
      if (product === A) {
        seen.afterFavorite = (await lines()).filter((line) => line.includes('찜')); shot('favorited');
        assert.ok(seen.afterFavorite.includes('찜 해제') && !seen.afterFavorite.includes('찜 추가'));
        await press('찜 해제'); await notice('찜에서 제거했습니다'); assert.equal((await favorites()).length, 0);
        await press('찜 추가'); await notice('찜에 저장했습니다');
      }
    }
    assert.deepEqual((await favorites()).map(({ productId }) => productId), [C, B, A].map(({ productId }) => productId));
    await engagement();
    for (const { title } of [A, B, C]) assert.equal((await find(isButton(`${title} 상세`), title)).enabled, true);
    shot('favorites');
    await press(`${B.title} 상세`); await find(({ text }) => text === B.title, 'opened favorite'); await find(isField('담을 수량'), 'product page');
  },
  // 3. 판매자가 품절로 바꾸면 신청할 수 있다. 재고가 있으면 신청 단추가 없다
  async restock() {
    await start(); await stock(A, 20);
    await openProduct(A);
    assert.equal(await find(isButton('기본 재입고 신청'), 'in stock', { missing: true }), undefined);
    for (const product of [A, B, C]) await stock(product, 0);
    await press('상품'); seen.soldOutList = (await lines()).filter((line) => line.includes('판매 가능한 상품') || line.endsWith('상세')); shot('sold-out-list');
    for (const product of [A, B, C]) {
      await openFavorite(product);
      assert.equal(await enabled('기본 담기'), false);
      await press('기본 재입고 신청'); await notice('재입고 신청을 저장했습니다');
      if (product === A) {
        seen.afterRestock = (await lines()).filter((line) => line.includes('재입고')); shot('restock-saved');
        assert.ok(seen.afterRestock.includes('기본 재입고 신청 중') && !seen.afterRestock.includes('기본 재입고 신청'));
        await press('기본 재입고 취소'); await notice('재입고 신청을 취소했습니다');
        assert.deepEqual((await restocks()).map(({ status: now }) => now), ['cancelled']);
        await press('기본 재입고 신청'); await notice('재입고 신청을 저장했습니다');
      }
    }
    assert.deepEqual((await restocks()).filter(({ status: now }) => now === 'active').map(({ productId, status: now }) => [productId, now]), [C, B, A].map(({ productId }) => [productId, 'active']));
    await engagement();
    const all = await lines();
    for (const { title } of [A, B, C]) assert.ok(all.includes(`${title} · 기본`));
    assert.ok(all.includes('신청 중') && all.includes('현재 품절'));
    await find(({ text }) => text === `${A.title} · 기본`, 'last restock'); shot('restocks');
    seen.sameCancelButtons = await cards(isButton('기본 재입고 취소')); assert.equal(seen.sameCancelButtons, 0);
    for (const { title } of [A, B, C]) assert.equal(await enabled(`${title} 기본 재입고 취소`), true);
    // 상품 목록에 없는 품절 상품도 신청 목록에서 바로 열린다
    await press(`${A.title} 기본 상품 보기`); await find(({ text }) => text === A.title, 'opened sold out');
    await find(isButton('기본 재입고 취소'), 'sold-out product page'); shot('opened-sold-out');
  },
  // 4. 가운데 신청(B)만 취소하고, 다시 신청하고, 찜도 하나만 제거한다
  async cancel() {
    await start(); await engagement();
    await press(`${B.title} 기본 재입고 취소`);
    const state = Object.fromEntries((await restocks()).reverse().map((item) => [item.productId, item.status]));
    assert.deepEqual([A, B, C].map(({ productId }) => state[productId]), ['active', 'cancelled', 'active']);
    await find(({ text }) => text === '신청 취소됨', 'cancelled'); shot('cancelled');
    await openFavorite(B); await press('기본 재입고 신청'); await notice('재입고 신청을 저장했습니다');
    assert.deepEqual((await restocks()).filter(({ productId }) => productId === B.productId).map(({ status: now }) => now), ['active', 'cancelled']);
    await engagement();
    await press(`${B.title} 찜 제거`);
    await until((nodes) => !nodes.some(isButton(`${B.title} 찜 제거`)), 'favorite gone');
    assert.deepEqual((await favorites()).map(({ productId }) => productId), [C, A].map(({ productId }) => productId));
    assert.equal((await restocks()).filter(({ status: now }) => now === 'active').length, 3, 'restock is kept');
    seen.afterRemove = dump().filter(({ text, top }) => text && top > 650 && top < 900).map(({ text }) => text); shot('removed');
  },
  // 5. 재고가 들어오면 '현재 구매 가능'이 되고 바로 상품으로 가서 담는다
  async available() {
    await start(); await openFavorite(A);
    await press('기본 재입고 취소'); await notice('재입고 신청을 취소했습니다'); await stock(A, 5);
    await press('기본 재입고 신청'); seen.alreadyAvailable = await notice('변경되었습니다'); shot('already-available');
    await stock(A, 0); await openFavorite(A); await press('기본 재입고 신청'); await notice('재입고 신청을 저장했습니다'); await stock(A, 5);
    await engagement();
    await find(({ text }) => text === '현재 구매 가능', 'available'); shot('available');
    await press(`${A.title} 기본 상품 보기`); await find(({ text }) => text === A.title, 'opened');
    assert.equal(await enabled('기본 재입고 취소'), true);
    assert.equal(await find(isButton('기본 재입고 신청'), 'in stock', { missing: true }), undefined);
    await press('기본 담기'); await notice('장바구니에 저장했습니다');
  },
  // 6. 판매 중지(실제 요청·승인), 비공개·알림 처리됨(DB)
  async states() {
    await start();
    const { requestId, id } = await post(`/catalog/seller/products/${C.productId}/sale-stop-requests`, C.seller, { reason: 'M13 stop' });
    await post(`/catalog/admin/sale-stop-requests/${requestId ?? id}/approve`, admin, {});
    sql(`UPDATE restock_subscriptions SET status='notified',notified_at=now() WHERE product_id='${A.productId}' AND status='active';`);
    assert.equal(await status('PUT', `/customer/favorites/${B.productId}`, customer), 200);
    sql(`DELETE FROM product_publications WHERE product_id='${B.productId}';`);
    await engagement();
    const all = await lines(); seen.states = all.slice(all.indexOf('내 찜 상품'));
    for (const line of ['판매 중지 상품', '현재 비공개 상품', '비공개 상품', '현재 비공개 상품 · 기본', '판매 중지', '알림 처리됨 · 실제 수신 미확인']) assert.ok(all.includes(line), line);
    assert.equal(await enabled('현재 비공개 상품 상세'), false); shot('states-favorites');
    await find(({ text }) => text === '알림 처리됨 · 실제 수신 미확인', 'notified'); shot('states-restock');
    assert.equal(await find(isButton('현재 비공개 상품 기본 상품 보기'), 'hidden', { missing: true }), undefined);
    await press(`${C.title} 상세`); seen.stopped = await lines(); shot('stopped-product');
    assert.ok(seen.stopped.some((line) => line.includes('판매가 중지된 상품입니다')) && !seen.stopped.some((line) => line.includes('판매 가능')));
    assert.equal(await enabled('기본 담기'), false);
    await engagement(); await press('현재 비공개 상품 찜 제거');
    await until((nodes) => !nodes.some(isButton('현재 비공개 상품 찜 제거')), 'hidden favorite gone');
    assert.deepEqual((await favorites()).map(({ productId }) => productId), [C.productId, A.productId]);
  },
  // 7. 조회 실패, 제거 응답 유실, 앱 재시작, 만료
  async failure() {
    await start();
    for (const [name, path, failed, empty, other] of [
      ['favorites', '/customer/favorites', '찜한 상품을 불러오지 못했습니다', '찜한 상품이 없습니다.', `${A.title} · 기본`],
      ['restocks', '/customer/restock-subscriptions', '재입고 신청을 불러오지 못했습니다', '재입고 신청이 없습니다.', `${A.title} 찜 제거`]]) {
      await proxy('503', path); await press('찜·재입고');
      await until((nodes) => says(nodes, '서버 기능을 사용할 수 없습니다'), '503 notice');
      const all = await lines(); seen[`failed-${name}`] = all.filter((line) => /없습니다|못했습니다|서버/.test(line)); shot(`failed-${name}`); await proxy('');
      assert.ok(all.some((line) => line.includes(failed)) && !all.includes(empty) && all.includes(other), name);
    }
    // 상품 화면: 상태를 모르면 추측하지 않고, 다시 확인하면 돌아온다
    await engagement(); await find(isButton(`${A.title} 상세`), 'A'); await proxy('503', '/customer/favorites'); await press(`${A.title} 상세`);
    await find(({ text }) => text.includes('상태를 확인하지 못했습니다'), 'unknown state');
    assert.equal(await enabled('기본 담기'), true); assert.equal(await find(isButton('찜 추가'), 'guess', { missing: true }), undefined);
    shot('unknown-state'); await proxy(''); await press('찜·재입고 상태 다시 확인'); await find(isButton('찜 해제'), 'state is back');
    await engagement(); await find(isButton(`${A.title} 찜 제거`), 'recovered');
    await proxy('lost', `/${A.productId}`); await press(`${A.title} 찜 제거`);
    await until((nodes) => says(nodes, '연결하지 못했습니다'), 'lost notice');
    seen.lost = { stored: (await favorites()).length, shown: dump().some(isButton(`${A.title} 찜 제거`)) }; shot('lost-remove');
    await proxy(''); await press(`${A.title} 찜 제거`);
    await until((nodes) => !nodes.some(isButton(`${A.title} 찜 제거`)), 'gone after retry');
    assert.deepEqual((await favorites()).map(({ productId }) => productId), [C.productId]);
    shell('am', 'force-stop', app); shell('monkey', '-p', app, '-c', 'android.intent.category.LAUNCHER', '1');
    await until((nodes) => nodes.some(isButton('로그아웃')), 'restored session', 60000);
    await engagement(); await find(isButton(`${C.title} 찜 제거`), 'kept after restart');
    // 만료된 채 상품을 열어도 공개 상품은 보인다
    await proxy('401', '/customer/favorites'); await press(`${C.title} 상세`);
    await find(({ text }) => text.includes('판매가 중지된 상품입니다'), 'public product stays'); assert.ok(dump().some(isButton('로그인')));
    shot('expired-product'); await proxy(''); await signIn(); await engagement();
    await proxy('401', '/customer/favorites'); await press('찜·재입고');
    await until((nodes) => nodes.some(isButton('구매자 로그인')), 'login screen');
    assert.equal(says(dump(), C.title), false); shot('expired'); await proxy('');
  },
  // 8. 다른 고객·다른 역할·비로그인·잘못된 번호
  async guards() {
    const mine = (await restocks()).find(({ status: now }) => now === 'active');
    seen.guards = { otherLists: [await get('/customer/favorites', other), await get('/customer/restock-subscriptions', other)],
      otherCancel: await status('DELETE', `/customer/restock-subscriptions/${mine.id}`, other),
      seller: await status('GET', '/customer/favorites', sellers[0]), anonymous: await status('GET', '/customer/favorites'),
      badId: await status('PUT', '/customer/favorites/x', customer), hidden: await status('PUT', `/customer/favorites/${B.productId}`, customer),
      stopped: await status('POST', '/customer/restock-subscriptions', customer, { productId: C.productId, optionId: C.optionId }) };
    assert.deepEqual(seen.guards, { otherLists: [[], []], otherCancel: 404, seller: 403, anonymous: 401, badId: 400, hidden: 404, stopped: 409 });
    assert.equal((await restocks()).find(({ id }) => id === mine.id).status, 'active');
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
console.log(`M13_NATIVE_PASS=${passes.length} ${JSON.stringify(seen, null, 1)}`);
