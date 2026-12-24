// ego-browser nodejs 전용: 개인 프로필과 분리된 시험 전용 프로필에서만 실행한다.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const root = 'D:/tmp/shoppingmall-w30fix-20261223';
const evidence = `${root}/evidence`;
const web = 'http://127.0.0.1:9091';
const api = 'http://127.0.0.1:9092';
const m = JSON.parse(await readFile(`${root}/manifest.json`, 'utf8'));
const c = JSON.parse(await readFile(`${root}/credential.json`, 'utf8'));
assert.notEqual(m.systemId, '7622490131194466339');
assert.equal(c.admin, 'qa+a0150030-support-admin@example.invalid');
await mkdir(evidence, { recursive: true });

const passes = [];
const observations = {};
const profileId = 'ShoppingmallQA';
assert.ok((await globalThis.profiles()).some(({ id }) => id === profileId), 'dedicated QA profile required');
const task = await globalThis.createTaskSpace('W30 settlement check', { profileId });
const page = task.page('p1');
const farmName = 'qa-a0150030-support-seller-a';
const owoolName = 'qa-a0150030-support-owool';
const emptyName = 'W30 거래 없는 판매자';
const commissionBox = 'section[aria-label="수수료 수동 기록"]';
const correctionBox = 'section[aria-label="정정 사건 기록"]';
const lateBox = 'section[aria-label="완료 후 추가 발생"]';
const historyBox = 'section[aria-label="조회 기간 완료 이력"]';
const totalBox = 'section[aria-label="전체 정산 자료 합계"]';
const groupBox = (name) => `section[aria-label="판매자 ${name} 정산 자료"]`;
const october = ['2026-10-01', '2026-10-31'];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());

const visible = (needle, timeout = 30000) => page.waitForFunction(
  (value) => document.body.innerText.includes(value), needle, { timeout });
const inside = (box, needle, timeout = 30000) => page.waitForFunction(
  ([selector, value]) => document.querySelector(selector)?.innerText.includes(value), [box, needle], { timeout });
const text = (selector) => page.evaluate((value) => document.querySelector(value)?.innerText ?? '', selector);
const amounts = (selector) => page.evaluate((value) => Object.fromEntries(
  [...document.querySelectorAll(`${value} > .settlement-totals > div`)].map((row) =>
    [row.querySelector('dt').innerText, row.querySelector('dd').innerText])), selector);
const shot = (name) => page.screenshot({ path: `${evidence}/${name}.png` });
const hydrated = (selector) => page.waitForFunction((value) =>
  Object.keys(document.querySelector(value) ?? {}).some((key) => key.startsWith('__reactProps$')),
selector, { timeout: 60000 });
const submit = (box) => page.evaluate((value) => document.querySelector(value).requestSubmit(), box);

async function session(role) {
  const response = await fetch(`${api}/auth/login`, { method: 'POST',
    headers: { 'content-type': 'application/json', origin: web },
    body: JSON.stringify({ email: c[role], password: c.password, role }) });
  assert.ok(response.ok, `${role} session`);
  return response.headers.get('set-cookie').split(';')[0];
}
const send = (cookie, path, body) => fetch(api + path, { method: 'POST',
  headers: { origin: web, cookie, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
  body: JSON.stringify(body) });
const readReport = async (cookie, [from, to], extra = '') => (await fetch(
  `${api}/admin/settlement?from=${from}&to=${to}${extra}`, { headers: { cookie } })).json();
const allEvents = (report) => [...report.groups, ...report.lateGroups].flatMap(({ items }) => items);
const ledger = async () => allEvents(await readReport(admin, ['2026-01-01', '2026-12-31']));

async function login(role) {
  await page.goto(`${web}/login`, { timeout: 60000 });
  await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
    `${api}/auth/logout`);
  await page.reload({ timeout: 60000 });
  await hydrated('.account-form');
  await page.selectOption('#login-role', role);
  await page.fill('#login-email', c[role]);
  await page.fill('#login-password', c.password);
  await submit('.account-form');
  await page.waitForFunction(() => location.pathname === '/account', undefined, { timeout: 60000 });
}
async function open(role) {
  await page.goto(`${web}/account/${role}/settlement`, { timeout: 60000 });
  await page.waitForSelector('.settlement-print', { timeout: 60000 });
}
async function query([from, to], choice = {}) {
  await page.fill('.settlement-filter input[name=from]', from);
  await page.fill('.settlement-filter input[name=to]', to);
  if (choice.sellerId !== undefined)
    await page.selectOption('form[aria-label="정산 조회 조건"] select[name=sellerId]', choice.sellerId);
  await submit('form[aria-label="정산 조회 조건"]');
  await inside('.settlement-print', `${from} ~ ${to} 발생 기준`);
}
async function fillCommission(value) {
  await page.selectOption(`${commissionBox} select[name=sellerId]`, value.sellerId);
  await page.fill(`${commissionBox} input[name=amountWon]`, String(value.amountWon));
  await page.fill(`${commissionBox} input[name=occurredAt]`, value.at);
  await page.fill(`${commissionBox} input[name=reason]`, value.reason);
}
async function fillCorrection(value) {
  await page.fill(`${correctionBox} input[name=originalEventId]`, value.id);
  await page.selectOption(`${correctionBox} select[name=direction]`, value.direction);
  await page.fill(`${correctionBox} input[name=amountWon]`, String(value.amountWon));
  await page.fill(`${correctionBox} input[name=reason]`, value.reason);
}
async function complete(name, reason) {
  await page.evaluate(([label, value]) => {
    const form = [...document.querySelectorAll('form.settlement-completion')]
      .find((item) => item.querySelector('h3').innerText === label);
    form.querySelector('input[name=reason]').value = value;
    form.requestSubmit();
  }, [name, reason]);
}
// 저장은 됐지만 첫 응답만 화면에 도착하지 않은 상황을 만든다.
const loseFirstResponse = (suffix) => page.evaluate((path) => {
  window.w30Original ??= window.fetch;
  window.w30Bodies = [];
  window.fetch = async (url, init) => {
    const response = await window.w30Original(url, init);
    if (!String(url).endsWith(path)) return response;
    window.w30Bodies.push(JSON.parse(init.body));
    if (window.w30Bodies.length === 1) throw new TypeError('response lost');
    return response;
  };
}, suffix);
const restoreFetch = () => page.evaluate(() => { window.fetch = window.w30Original; return window.w30Bodies; });

const customer = await session('customer');
const seller = await session('seller');
const admin = await session('admin');

// 1. 고객·판매자 계정은 관리자 정산을 읽거나 기록할 수 없다
await login('customer');
await page.goto(`${web}/account/admin/settlement`, { timeout: 60000 });
await visible('현재 역할로는 정산 자료를 볼 수 없습니다', 60000);
assert.equal(await page.evaluate(() => Boolean(document.querySelector('.settlement-print'))), false);
for (const cookie of [customer, seller]) {
  assert.equal((await fetch(`${api}/admin/settlement?from=${october[0]}&to=${october[1]}`, { headers: { cookie } })).status, 403);
  assert.equal((await send(cookie, '/admin/settlement/commissions', { sellerId: m.farm, requestId: randomUUID(),
    amountWon: 100, occurredAt: '2026-10-10T00:00:00.000Z', reason: '권한 없음' })).status, 403);
  assert.equal((await send(cookie, '/admin/settlement/completions', { sellerId: m.farm, from: october[0],
    to: october[1], reason: '권한 없음', expectedEventCount: 0 })).status, 403);
}
passes.push('customer and seller accounts can neither read nor record admin settlement');

// 2. 실제 주문·환불 금액: 상품은 농가, 배송비는 발송 담당에 표시된다
const claim = await send(customer, '/customer/support/claims', { orderId: m.orderId, shipmentOrderId: m.shipmentId,
  optionId: m.optionId, kind: 'RETURN', reasonCode: 'damaged', reason: 'W30 환불 발생용', quantity: 1 });
assert.equal(claim.status, 200);
const claimId = (await claim.json()).id;
assert.equal((await send(admin, `/admin/support/claims/${claimId}/decision`,
  { decision: 'approve', reason: 'W30 모의 환불', version: 1 })).status, 200);
await login('admin');
await open('admin');
await inside(groupBox(farmName), '상품 환불', 60000);
assert.equal((await amounts(groupBox(farmName)))['상품 환불'], '23,000원');
assert.ok((await text(groupBox(farmName))).includes(m.orderId));
await query(october);
const farmBefore = await amounts(groupBox(farmName));
assert.equal(farmBefore['상품 매출'], '46,000원');
assert.equal(farmBefore['배송비'], '0원');
assert.equal(farmBefore['상품 환불'], '0원');
const owoolBefore = await amounts(groupBox(owoolName));
assert.equal(owoolBefore['배송비'], '3,000원');
assert.equal(owoolBefore['상품 매출'], '0원');
const totals = await amounts(totalBox);
assert.deepEqual([totals['상품 매출'], totals['배송비'], totals['수수료']], ['46,000원', '3,000원', '0원']);
passes.push('order sale, delivery fee and later refund appear by seller and occurrence date');

// 3. 수수료 기록: 한국 시각 월말 경계, 공백 근거 거부, 응답 유실 뒤 재시도 1건
await fillCommission({ sellerId: m.farm, amountWon: 5000, at: '2026-10-31T23:59', reason: '   ' });
await submit(`${commissionBox} form`);
await visible('수수료 기록에 실패했습니다. (400)');
assert.equal((await ledger()).filter(({ kind }) => kind === 'commission').length, 0);
await loseFirstResponse('/admin/settlement/commissions');
await fillCommission({ sellerId: m.farm, amountWon: 5000, at: '2026-10-31T23:59', reason: 'W30 10월 말 수수료' });
await submit(`${commissionBox} form`);
await page.waitForFunction(() => document.querySelector('main [role=alert]')?.innerText, undefined, { timeout: 20000 });
observations.commissionLostMessage = await text('main [role=alert]');
await submit(`${commissionBox} form`);
await visible('수수료 발생 내역을 기록했습니다');
const commissionBodies = await restoreFetch();
assert.equal(commissionBodies.length, 2);
assert.equal(commissionBodies[0].requestId, commissionBodies[1].requestId);
await inside(groupBox(farmName), 'W30 10월 말 수수료');
await fillCommission({ sellerId: m.farm, amountWon: 700, at: '2026-11-01T00:00', reason: 'W30 11월 첫 수수료' });
await submit(`${commissionBox} form`);
await page.waitForFunction(() => document.querySelector('main [role=status]')?.innerText.includes('기록했습니다'),
  undefined, { timeout: 20000 });
await query(october);
assert.equal((await text('.settlement-print')).includes('W30 11월 첫 수수료'), false);
assert.equal((await amounts(groupBox(farmName)))['수수료'], '5,000원');
assert.equal((await ledger()).filter(({ kind }) => kind === 'commission').length, 2);
await shot('october-before-completion');
passes.push('commission follows the Seoul month boundary and a lost response keeps one record');

// 4. 기록에 성공하면 양식이 비워져 한 번 더 눌러도 중복 저장되지 않는다
await fillCommission({ sellerId: m.owool, amountWon: 300, at: '2026-10-20T10:00', reason: 'W30 두 번 누름' });
await submit(`${commissionBox} form`);
await inside(groupBox(owoolName), 'W30 두 번 누름');
const leftover = await page.evaluate((box) => document.querySelector(`${box} input[name=reason]`).value, commissionBox);
await submit(`${commissionBox} form`);
await new Promise((done) => setTimeout(done, 3000));
observations.secondClick = { formKept: leftover,
  records: (await ledger()).filter(({ reason }) => reason === 'W30 두 번 누름').length };
assert.deepEqual(observations.secondClick, { formKept: '', records: 1 });
passes.push('a saved commission clears its form and a second click stores nothing');

// 5. 기간 완료: 보지 못한 수수료가 있으면 막고 새 금액을 보여 준 뒤, 다시 확인해야 완료된다
await open('admin');
await query(october);
const seenFarm = (await amounts(groupBox(farmName)))['수수료'];
assert.equal(seenFarm, '5,000원');
assert.equal((await send(admin, '/admin/settlement/commissions', { sellerId: m.farm, requestId: randomUUID(),
  amountWon: 9000, occurredAt: '2026-10-15T03:00:00.000Z', reason: 'W30 관리자가 보지 못한 수수료' })).status, 201);
assert.equal((await text('.settlement-print')).includes('보지 못한 수수료'), false);
await complete(farmName, 'W30 5,000원 확인 후 완료');
await page.waitForFunction(() => [...document.querySelectorAll('main [role=status],main [role=alert]')]
  .some(({ innerText }) => /완료 여부를 기록했습니다|겹칩니다|달라져|실패/.test(innerText)), undefined, { timeout: 20000 });
await inside(groupBox(farmName), 'W30 관리자가 보지 못한 수수료');
observations.unseenAtCompletion = { shownCommission: seenFarm, alert: await text('main [role=alert]'),
  completions: (await readReport(admin, october, `&sellerId=${m.farm}`)).completions.length,
  reloadedCommission: (await amounts(groupBox(farmName)))['수수료'] };
assert.match(observations.unseenAtCompletion.alert, /달라져 완료하지 않았습니다/);
assert.equal(observations.unseenAtCompletion.completions, 0);
assert.equal(observations.unseenAtCompletion.reloadedCommission, '14,000원');
await shot('completion-refused-with-new-amount');
passes.push('completion is refused when events were added after the admin looked, and the new amount is shown');
await complete(farmName, 'W30 14,000원 확인 후 완료');
await visible('완료 여부를 기록했습니다');
await page.waitForSelector('.settlement-print');
const afterCompletion = await readReport(admin, october, `&sellerId=${m.farm}`);
assert.equal(afterCompletion.completions.length, 1);
const frozen = afterCompletion.completions[0].frozenTotals;
assert.equal(frozen.commission, 14000);
await inside(historyBox, 'W30 14,000원 확인 후 완료');
const candidates = await page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('section[aria-label="판매자별 완료 기록"] > .account-card')]
    .map((card) => [card.querySelector('h3').innerText, card.tagName])));
assert.deepEqual(candidates, { [farmName]: 'DIV', [owoolName]: 'FORM', [emptyName]: 'FORM' });
passes.push('completing one seller with order amounts leaves the others open');

// 6. 완료 뒤 같은 기간 수수료는 추가 발생으로만 표시되고 완료 금액은 그대로다
await fillCommission({ sellerId: m.farm, amountWon: 1300, at: '2026-10-25T09:00', reason: 'W30 늦은 수수료' });
await submit(`${commissionBox} form`);
await inside(lateBox, 'W30 늦은 수수료');
const lateReport = await readReport(admin, october, `&sellerId=${m.farm}`);
assert.deepEqual(lateReport.completions[0].frozenTotals, frozen);
assert.equal(lateReport.lateTotals.commission, 1300);
assert.equal((await text(groupBox(farmName))).includes('W30 늦은 수수료'), false);
assert.equal(await page.evaluate((box) => [...document.querySelectorAll(`${box} li .settlement-totals > div`)]
  .find((row) => row.querySelector('dt').innerText === '수수료').querySelector('dd').innerText, historyBox),
`${frozen.commission.toLocaleString('ko-KR')}원`);
await shot('late-commission');
passes.push('a late commission stays outside the frozen completion amounts');

// 7. 완료 응답 유실: 완료는 한 번만 남고 다시 조회하면 이력으로 확인된다
await loseFirstResponse('/admin/settlement/completions');
await complete(owoolName, 'W30 응답 유실 완료');
await page.waitForFunction(() => document.querySelector('main [role=alert]')?.innerText, undefined, { timeout: 20000 });
const lostCompletion = await text('main [role=alert]');
await complete(owoolName, 'W30 응답 유실 완료');
await visible('이미 완료된 기간과 겹칩니다. 기간을 확인해 주세요');
observations.completionLost = { firstMessage: lostCompletion };
await inside(historyBox, 'W30 응답 유실 완료');
await visible('이미 완료된 기간과 겹칩니다. 기간을 확인해 주세요');
await restoreFetch();
assert.equal((await readReport(admin, october, `&sellerId=${m.owool}`)).completions.length, 1);
passes.push('a lost completion response leaves exactly one completion, shown right after the retry');

// 8. 정정: 목록 선택 안내, 잔액 초과·없는 ID 거부, 응답 유실 재시도 1건, 완료 금액 불변
const original = (await ledger()).find(({ reason }) => reason === 'W30 10월 말 수수료');
await query(october);
await fillCorrection({ id: randomUUID(), direction: 'decrease', amountWon: 100, reason: 'W30 없는 원사건' });
await inside(correctionBox, '현재 조회에서 찾지 못한 ID입니다');
await submit(`${correctionBox} form`);
await visible('정정 기록에 실패했습니다. (403)');
await fillCorrection({ id: original.id, direction: 'decrease', amountWon: 5001, reason: 'W30 초과 감소' });
await inside(correctionBox, `선택한 원사건: ${farmName}`);
await submit(`${correctionBox} form`);
await visible('정정액이 원사건 잔액을 초과하거나 같은 요청 번호의 내용이 다릅니다');
await loseFirstResponse('/admin/settlement/corrections');
await fillCorrection({ id: original.id, direction: 'decrease', amountWon: 2000, reason: 'W30 오입력 정정' });
await submit(`${correctionBox} form`);
await page.waitForFunction(() => {
  const alert = document.querySelector('main [role=alert]')?.innerText;
  return alert && !alert.includes('잔액을 초과');
}, undefined, { timeout: 20000 });
await submit(`${correctionBox} form`);
await visible(`원사건 ${original.id} · 감소 2,000원`);
const correctionBodies = await restoreFetch();
assert.equal(correctionBodies[0].requestId, correctionBodies[1].requestId);
assert.equal(await page.evaluate((box) => document.querySelector(`${box} input[name=reason]`).value, correctionBox), '');
await submit(`${correctionBox} form`);
await new Promise((done) => setTimeout(done, 2000));
const corrections = (await ledger()).filter(({ kind }) => kind === 'correction');
assert.equal(corrections.length, 1);
assert.deepEqual((await readReport(admin, october, `&sellerId=${m.farm}`)).completions[0].frozenTotals, frozen);
await query([today, today]);
await inside(groupBox(farmName), '정정 · 수수료 감소');
const todayFarm = await amounts(groupBox(farmName));
assert.deepEqual([todayFarm['수수료'], todayFarm['상품 환불']], ['-2,000원', '23,000원']);
await shot('correction-today');
passes.push('correction rejects over-decrease and unknown IDs, survives a lost response and a second click once, and keeps frozen amounts');

// 9. 인쇄 단추와 재방문, 판매자 화면의 같은 금액
await query(october, { sellerId: m.farm });
await page.evaluate(() => { window.w30Prints = 0; window.print = () => { window.w30Prints += 1; }; });
await page.evaluate(() => [...document.querySelectorAll('button')].find(({ innerText }) => innerText.includes('인쇄')).click());
assert.equal(await page.evaluate(() => window.w30Prints), 1);
const adminHistory = await text(historyBox);
const adminLate = await text(lateBox);
await login('seller');
await open('seller');
await query(october);
assert.equal(await text(historyBox), adminHistory);
assert.equal(await text(lateBox), adminLate);
assert.equal((await text('.settlement-print')).includes(owoolName), false);
assert.equal(await page.evaluate(() => Boolean(document.querySelector('.settlement-completion'))), false);
passes.push('print opens once and the seller sees the same frozen and late amounts, own records only');

await page.evaluate(async (url) => { await fetch(url, { method: 'POST', credentials: 'include' }); },
  `${api}/auth/logout`);
await writeFile(`${evidence}/result.json`, JSON.stringify({ page: 'W30', systemId: m.systemId,
  profile: profileId, passes, observations }, null, 2));
console.log(`W30_BROWSER_PASS=${passes.length} ${JSON.stringify(observations, null, 1)}`);
