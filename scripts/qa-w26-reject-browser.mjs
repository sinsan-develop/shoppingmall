// ego-browser nodejs 전용: createTaskSpace를 제공하는 런타임에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w26-20261222';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const reason = 'W26 격리 반려 사유: 이미 포장이 완료된 주문';
const m = JSON.parse(await readFile(`${root}/w26-manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/w26-credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.admin, 'qa+a0150026-refund-admin@example.invalid');
await mkdir(evidence, { recursive: true });

// 준비: 실제 고객 API로 환불 요청 한 건을 접수한다.
const login = await fetch(`${api}/auth/login`, { method: 'POST',
  headers: { 'content-type': 'application/json', origin: web },
  body: JSON.stringify({ email: c.customer, password: c.password, role: 'customer' }) });
assert.ok(login.ok, `customer login ${login.status}`);
const cookie = login.headers.get('set-cookie').split(';')[0];
const customerPath = `${api}/customer/checkout/orders/${m.orderId}/refund-cases`;
const created = await fetch(customerPath, { method: 'POST',
  headers: { 'content-type': 'application/json', origin: web, cookie, 'idempotency-key': randomUUID() },
  body: JSON.stringify({ shipmentOrderId: m.shipmentId, lines: [{ optionId: m.optionId, quantity: 1 }],
    reasonCode: 'customer_request', reason: 'W26 고객 요청 사유' }) });
assert.equal(created.status, 201, await created.clone().text());
const caseId = (await created.json()).id;

const passes = [];
const task = await globalThis.createTaskSpace('W26 refund rejection check');
const page = task.page('p1');
const text = (needle) => page.waitForFunction((value) => document.body.innerText.includes(value),
  needle, { timeout: 20000 });
const detail = () => page.evaluate(async ({ url }) => {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store' });
  return { status: response.status, body: await response.json() };
}, { url: `${api}/refunds/admin/cases/${caseId}` });

await page.goto(`${web}/login`);
await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
  .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
await page.selectOption('#login-role', 'admin');
await page.fill('#login-email', c.admin);
await page.fill('#login-password', c.password);
await page.evaluate(() => { document.querySelector('.account-form').requestSubmit(); });
await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });

await page.goto(`${web}/account/admin/refunds`);
await page.waitForSelector('.refund-case-button', { timeout: 60000 });
await page.click('.refund-case-button');
await page.waitForSelector('#refund-rejection-reason');

await page.click('.refund-reject-form button[type=submit]');
assert.equal(await page.evaluate(() =>
  document.querySelector('#refund-rejection-reason').validity.valueMissing), true);
assert.equal((await detail()).body.status, 'REQUESTED');
passes.push('empty reason is blocked and request stays REQUESTED');

await page.fill('#refund-rejection-reason', '   ');
await page.click('.refund-reject-form button[type=submit]');
await text('처리 결과를 확인하지 못했습니다');
assert.equal((await detail()).body.status, 'REQUESTED');
passes.push('blank-only reason is refused by server and request stays REQUESTED');

await page.fill('#refund-rejection-reason', reason);
await page.click('.refund-reject-form button[type=submit]');
await text('환불 요청을 반려했습니다');
const saved = await detail();
assert.deepEqual([saved.status, saved.body.status, saved.body.decisionReason], [200, 'REJECTED', reason]);
assert.equal(await page.evaluate(() => Boolean(document.querySelector('#refund-rejection-reason'))), false);
await page.screenshot({ path: `${evidence}/reject-saved.png` });
passes.push('reject button saves exact reason and removes decision forms');

await page.reload();
await page.waitForSelector('.refund-case-button', { timeout: 60000 });
assert.match(await page.evaluate(() => document.querySelector('.refund-case-button').innerText), /요청 반려/);
await page.click('.refund-case-button');
await page.waitForFunction((value) => [...document.querySelectorAll('.refund-history li')]
  .some((item) => item.textContent.includes('요청 반려') && item.textContent.includes(value)),
reason, { timeout: 20000 });
assert.equal(await page.evaluate(() => Boolean(document.querySelector('#refund-rejection-reason'))), false);
assert.deepEqual((await detail()).body, saved.body);
await page.evaluate(() => document.querySelector('.refund-detail-panel').scrollIntoView());
await page.screenshot({ path: `${evidence}/reject-revisited.png` });
passes.push('revisit shows rejected status and exact reason without decision forms');

const customer = await (await fetch(`${customerPath}/${caseId}`, { headers: { cookie } })).json();
assert.equal(customer.status, 'REJECTED');
assert.equal(Object.hasOwn(customer, 'decisionReason'), false);
passes.push('customer API shows REJECTED without internal decision reason field');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W26',
  scope: 'previously unverified rejection and revisit only', systemId: m.systemId, caseId, passes }, null, 2));
console.log(`W26_BROWSER_PASS=${passes.length}`);
