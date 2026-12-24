// ego-browser nodejs 전용: 시험 전용 프로필에서 PG 모의 결제창과 장바구니 복귀를 실제로 눌러 확인한다.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-m18-20261224';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const db = 'shoppingmall_s7_pg_a0180018';
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
await mkdir(evidence, { recursive: true });
const sql = (text) => execFileSync('ssh', ['WSL-server', `docker exec -i shoppingmall-m18-20261224-pg psql -v ON_ERROR_STOP=1 -U postgres -d ${db} -qAt`], { input: text }).toString().trim();
const systemId = sql('SELECT system_identifier FROM pg_control_system();');
assert.notEqual(systemId, '7622490131194466339');

const passes = []; const seen = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('M18 PG mock check', { profileId });
const page = task.page('p1');
const wait = (check, argument, timeout = 60000) => page.waitForFunction(check, argument, { timeout });
const body = () => page.evaluate(() => document.body.innerText);
const says = (text) => wait((value) => document.body.innerText.includes(value), text);
const usable = (label) => wait((value) => [...document.querySelectorAll('button')].some((node) => node.innerText === value && !node.disabled &&
  Object.keys(node).some((name) => name.startsWith('__reactProps$'))), label);
async function press(label) { await usable(label); await page.click(`loc=role:button[name="${label}"]`); }
const state = () => JSON.parse(sql(`SELECT json_build_object('attempts',(SELECT string_agg(status,',' ORDER BY created_at) FROM payment_attempts),
  'events',(SELECT count(*) FROM payment_events),'orders',(SELECT string_agg(status,',' ORDER BY created_at) FROM checkout_orders),
  'stock',(SELECT on_hand_quantity FROM inventory_levels WHERE option_id='${c.optionId}'));`));
/** 결제 버튼을 누르고 실제로 열린 결제창을 돌려준다. */
async function pay() {
  const opened = page.waitForEvent('popup', { timeout: 60000 });
  await press('PG 브라우저 모의 결제'); const popup = await opened;
  await popup.waitForFunction(() => [...document.querySelectorAll('button')].some((node) => node.innerText === '모의 승인' && !node.disabled), undefined, { timeout: 90000 });
  assert.equal(await popup.url(), `${web}/payments/pg-mock/authorize`, 'proof is removed from the address');
  return popup;
}
async function choose(popup, label) { await popup.click(`loc=role:button[name="${label}"]`).catch((error) => { if (!/closed|detached|destroyed|navigat/i.test(error.message)) throw error; }); }
async function order() {
  await page.goto(`${web}/cart`, { timeout: 90000 });
  await press('결제 준비 · 15분 재고 예약'); await wait(() => document.querySelector('#checkout-address option:nth-child(2)'));
  await page.selectOption('#checkout-address', 1).catch(() => undefined); await press('결제대기 주문 생성'); await usable('PG 브라우저 모의 결제');
}
const step = async (name, run) => { await run(); passes.push(name); console.log(`ok ${name}`); };
let failed;
try {
  await page.goto(`${web}/login`, { timeout: 90000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`);
  await wait(() => Object.keys(document.querySelector('.account-form') ?? {}).some((name) => name.startsWith('__reactProps$')));
  await page.selectOption('#login-role', 'customer'); await page.fill('#login-email', c.emails.customerA); await page.fill('#login-password', c.password);
  await page.evaluate(() => document.querySelector('.account-form').requestSubmit()); await wait(() => location.pathname === '/account');
  const before = state(); await order();

  await step('cancel, fail, decline and delay leave the order unpaid', async () => {
    const texts = {};
    for (const [label, text] of [['모의 취소', 'PG 모의 결제를 취소했습니다'], ['모의 실패', '모의 결제창에서 실패했습니다'], ['모의 거절', 'PG 모의 결제가 거절됐습니다'], ['모의 지연', 'PG 모의 결제가 아직 확인되지 않았습니다']]) {
      const popup = await pay(); if (label === '모의 취소') await popup.screenshot({ path: `${evidence}/web-authorize.png` });
      await choose(popup, label); await says(text); await usable('PG 브라우저 모의 결제'); texts[label] = text;
      assert.equal((await body()).includes('주문 확정을 확인했습니다'), false);
    }
    seen.unpaid = state(); assert.equal(seen.unpaid.orders, 'PENDING_PAYMENT'); assert.equal(seen.unpaid.stock, before.stock); assert.equal(seen.unpaid.events, 1, 'only the declined result is an event');
    assert.deepEqual(seen.unpaid.attempts.split(',').sort(), ['DECLINED', 'PENDING', 'PENDING', 'PENDING']); await page.screenshot({ path: `${evidence}/web-delay.png` });
  });
  await step('closing the payment window cancels it', async () => {
    const popup = await pay(); await popup.close(); await says('PG 모의 결제를 취소했습니다'); await usable('PG 브라우저 모의 결제');
  });
  await step('a stored result is applied once through the recheck button', async () => {
    sql(`CREATE FUNCTION qa_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa fault'; END $$; CREATE TRIGGER qa_break BEFORE INSERT ON order_status_events FOR EACH ROW EXECUTE FUNCTION qa_break();`);
    try { await choose(await pay(), '모의 승인'); await usable('서버 처리 재확인'); } finally { sql('DROP TRIGGER qa_break ON order_status_events; DROP FUNCTION qa_break();'); }
    assert.equal((await body()).includes('주문 확정을 확인했습니다'), false); assert.equal(state().orders, 'PENDING_PAYMENT'); assert.equal(state().stock, before.stock); await page.screenshot({ path: `${evidence}/web-unconfirmed.png` });
    await press('서버 처리 재확인'); await says('PG 모의 결제 승인과 주문 확정을 확인했습니다'); seen.recovered = state();
    assert.equal(seen.recovered.orders, 'PAID'); assert.equal(seen.recovered.stock, before.stock - 1); assert.equal(seen.recovered.events, 2);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some((node) => node.innerText === 'PG 브라우저 모의 결제')), false); await page.screenshot({ path: `${evidence}/web-paid.png` });
  });
  await step('an approved payment is confirmed at once on a narrow screen', async () => {
    const added = await page.evaluate(async (url) => (await fetch(url, { method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quantity: 1 }) })).status,
      `${api}/customer/cart/items/${c.optionId}`); assert.ok(added < 300);
    await page.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false }); await order();
    seen.narrow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: innerWidth })); assert.ok(seen.narrow.scroll <= seen.narrow.width); await page.screenshot({ path: `${evidence}/web-390.png` });
    await choose(await pay(), '모의 승인'); await says('PG 모의 결제 승인과 주문 확정을 확인했습니다'); seen.approved = state();
    assert.equal(seen.approved.orders, 'PAID,PAID'); assert.equal(seen.approved.stock, before.stock - 2); assert.equal(seen.approved.events, 3);
    seen.storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })); assert.equal(/verifier|decisionTicket|transactionId/.test(seen.storage), false); delete seen.storage;
    await page.cdp('Emulation.clearDeviceMetricsOverride');
  });
  await step('a payment window opened without a transaction cannot decide anything', async () => {
    await page.goto(`${web}/payments/pg-mock/authorize`, { timeout: 60000 }); await says('더 이상 쓸 수 없습니다'); assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].every((node) => node.disabled)), true);
  });
} catch (error) { failed = error; await page.screenshot({ path: `${evidence}/web-failed.png` }).catch(() => undefined); console.log((await body().catch(() => '')).slice(0, 1500)); }
await writeFile(`${evidence}/web-result.json`, JSON.stringify({ systemId, passes, seen, failed: failed?.message }, null, 1));
await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); }, `${api}/auth/logout`).catch(() => undefined);
await task.finish({ keep: [] });
if (failed) throw failed;
console.log(`M18_WEB_PASS ${passes.length}`);
