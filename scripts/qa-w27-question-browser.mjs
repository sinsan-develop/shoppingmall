// ego-browser nodejs 전용: createTaskSpace를 제공하는 런타임에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w27-20261222';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const text = { target: 'W27 공개할 문의', kept: 'W27 공개하지 않을 문의',
  first: 'W27 첫 번째 답변', second: 'W27 수정된 두 번째 답변', keptAnswer: 'W27 비공개 답변' };
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.admin, 'qa+a0150027-admin@example.invalid');
await mkdir(evidence, { recursive: true });

// 준비: 화면 근거가 이미 있는 문의 접수·판매자 답변은 실제 역할 API로 만든다.
async function session(email, role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email, password: c.password, role }) });
  assert.ok(response.ok, `${role} login ${response.status}`);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  return async (path, body) => {
    const result = await fetch(`${api}${path}`, { method: 'POST', headers: {
      'content-type': 'application/json', origin: web, cookie, 'idempotency-key': randomUUID() },
    body: JSON.stringify(body) });
    assert.equal(result.status, 200, `${path} ${await result.clone().text()}`);
    return result.json();
  };
}
const customer = await session(c.customer, 'customer');
const seller = await session(c.seller, 'seller');
const target = await customer('/customer/support/questions', { productId: m.productId, text: text.target });
const kept = await customer('/customer/support/questions', { productId: m.productId, text: text.kept });
await seller(`/seller/support/questions/${target.id}/replies`, { text: text.first });
await seller(`/seller/support/questions/${target.id}/replies`, { text: text.second });
await seller(`/seller/support/questions/${kept.id}/replies`, { text: text.keptAnswer });

const publicAnswers = async () => (await fetch(`${api}/catalog/products/${m.productId}/questions`)).json();
const passes = [];
const task = await globalThis.createTaskSpace('W27 question publish check');
const page = task.page('p1');
const visible = (needle) => page.waitForFunction((value) => document.body.innerText.includes(value),
  needle, { timeout: 30000 });
const body = () => page.evaluate(() => document.body.innerText);
const adminList = () => page.evaluate(() =>
  document.querySelector('section[aria-labelledby="admin-question-list-title"]').innerText);
async function openProduct() {
  await page.goto(`${web}/products/${m.productId}`);
  await page.waitForFunction(() => {
    const section = document.querySelector('section[aria-labelledby="product-questions-title"]');
    return section && !section.innerText.includes('공개 문의를 불러오는 중');
  }, undefined, { timeout: 60000 });
  return page.evaluate(() => {
    const section = document.querySelector('section[aria-labelledby="product-questions-title"]');
    section.scrollIntoView();
    return { text: section.innerText, items: section.querySelectorAll('ol li').length };
  });
}
const publish = (answer) => page.evaluate((value) => {
  const item = [...document.querySelectorAll('section[aria-labelledby="admin-question-detail-title"] li')]
    .find((entry) => entry.innerText.includes(value));
  item.querySelector('button').click();
}, answer);

await page.goto(`${web}/login`);
await page.waitForFunction(() => Object.keys(document.querySelector('.account-form') ?? {})
  .some((key) => key.startsWith('__reactProps$')), undefined, { timeout: 60000 });
await page.selectOption('#login-role', 'admin');
await page.fill('#login-email', c.admin);
await page.fill('#login-password', c.password);
await page.evaluate(() => { document.querySelector('.account-form').requestSubmit(); });
await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });

const before = await openProduct();
assert.match(before.text, /공개된 문의가 없습니다/);
for (const hidden of Object.values(text)) assert.equal(before.text.includes(hidden), false);
passes.push('answered but unapproved questions are absent from the product page');

await page.goto(`${web}/account/admin/support/questions`);
await visible(text.target);
assert.ok((await adminList()).includes(text.kept));
await page.click(`section[aria-labelledby="admin-question-list-title"] button:has-text("${text.target}")`);
await visible(text.second);
await page.cdp('Network.enable');
await page.cdp('Network.setBlockedURLs', { urls: ['*/publish'] });
await publish(text.first);
await visible('공개 결과를 확인하지 못했습니다');
assert.deepEqual(await publicAnswers(), []);
await page.screenshot({ path: `${evidence}/publish-failed.png` });
await page.cdp('Network.setBlockedURLs', { urls: [] });
passes.push('blocked publish shows Korean notice and nothing becomes public');

await publish(text.first);
await visible('선택한 답변과 질문을 상품 Q&A에 공개했습니다');
const afterList = await adminList();
assert.deepEqual([afterList.includes(text.target), afterList.includes(text.kept)], [false, true]);
await page.screenshot({ path: `${evidence}/published-first.png` });
const first = await openProduct();
assert.equal(first.items, 1);
assert.ok(first.text.includes(text.target) && first.text.includes(text.first));
for (const hidden of [text.second, text.kept, text.keptAnswer]) assert.equal(first.text.includes(hidden), false);
passes.push('retry publishes only the chosen answer; other answer and question stay private');

await page.goto(`${web}/account/admin/support/questions?id=${target.id}`);
await visible('질문 본문: ' + text.target);
assert.match(await body(), /PUBLISHED · 상품/);
assert.match(await page.evaluate((value) =>
  [...document.querySelectorAll('section[aria-labelledby="admin-question-detail-title"] li')]
    .find((entry) => entry.innerText.includes(value)).innerText, text.first), /SUBMITTED, PUBLISHED/);
passes.push('direct id revisit restores published status and answer history');

await publish(text.second);
await visible('선택한 답변과 질문을 상품 Q&A에 공개했습니다');
await page.selectOption('#admin-question-status', 'PUBLISHED');
await page.waitForFunction((value) =>
  document.querySelector('section[aria-labelledby="admin-question-list-title"] ul')?.innerText.includes(value),
text.target, { timeout: 20000 });
assert.equal((await adminList()).includes(text.kept), false);
const second = await openProduct();
assert.equal(second.items, 1);
assert.ok(second.text.includes(text.second));
assert.equal(second.text.includes(text.first), false);
assert.deepEqual(await publicAnswers(),
  [{ questionId: target.id, question: text.target, answer: text.second }]);
await page.screenshot({ path: `${evidence}/product-replaced.png` });
passes.push('publishing another answer replaces the public one; PUBLISHED filter lists only it');

await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W27',
  scope: 'previously unverified publish boundaries only', systemId: m.systemId,
  questionId: target.id, passes }, null, 2));
console.log(`W27_BROWSER_PASS=${passes.length}`);
