import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CustomerApi, CustomerApiError } from '../src/customer-api.ts';
import { createPgMockFlow, isPgMockReturn, pgMockText } from '../src/pg-mock-core.ts';

const id = 'T'.repeat(43); const code = 'C'.repeat(43); const orderId = randomUUID(); const attemptId = randomUUID();
const authorizeUrl = `http://127.0.0.1:9091/payments/pg-mock/authorize#transactionId=${id}&decisionTicket=${'D'.repeat(43)}`;
function setup(answers = {}, opener) {
  const calls = []; const opened = []; const server = { attempt: 'PENDING', order: 'PENDING_PAYMENT' };
  const send = async (url, options) => {
    const path = new URL(url).pathname; const name = path.split('/').at(-1); const body = options.body && JSON.parse(options.body);
    calls.push({ name, body, requestId: options.headers['idempotency-key'] });
    const answer = await answers[name]?.(body, server); if (answer) return answer;
    const attempt = { id: attemptId, status: server.attempt, amountWon: 5000 };
    return Response.json({ start: { status: 'ready', transactionId: id, attempt, authorizeUrl, expiresAt: new Date(Date.now() + 300000).toISOString(), mockOnly: true },
      complete: { attempt, mockOnly: true }, reconcile: { attempt, mockOnly: true }, cancel: { status: 'cancelled', mockOnly: true },
      [attemptId]: attempt, [orderId]: { id: orderId, status: server.order, payableWon: 5000, shipments: [] } }[name]);
  };
  const api = new CustomerApi({ apiOrigin: 'http://127.0.0.1:9092', webOrigin: 'http://127.0.0.1:9091', createKey: randomUUID, send });
  const flow = createPgMockFlow({ api, randomBytes: () => randomBytes(32), createKey: randomUUID, digest: async (text) => createHash('sha256').update(text).digest(),
    openUrl: opener ?? (async (url) => { opened.push(url); }) });
  const count = (name) => calls.filter((call) => call.name === name).length;
  const back = (tail = `code=${code}`, state = calls.findLast((call) => call.name === 'start').body.state) => `owoolmall-dev://payments/pg-mock/return#transactionId=${id}&state=${state}&${tail}`;
  const run = async () => { await flow.start(orderId); return flow.accept(back()); };
  return { flow, api, calls, opened, server, count, back, run };
}
const offline = async () => { throw new TypeError('network'); };
const http = (status, body = {}) => async () => Response.json(body, { status });

test('앱은 서버가 준 결제창만 열고 시도와 주문을 다시 조회해야 결제 완료로 본다', async () => {
  const s = setup(); s.server.attempt = 'APPROVED'; s.server.order = 'PAID'; const result = await s.run();
  assert.deepEqual([result.kind, result.order.status], ['paid', 'PAID']); assert.deepEqual(s.opened, [authorizeUrl]);
  const start = s.calls[0]; const done = s.calls.find((call) => call.name === 'complete').body;
  assert.equal(start.body.client, 'android'); assert.equal(start.body.challenge, createHash('sha256').update(done.verifier).digest('base64url')); assert.ok(!('verifier' in start.body));
  s.server.order = 'PENDING_PAYMENT'; assert.equal((await s.run()).kind, 'unconfirmed');
});

test('거절·지연·검토·취소·실패를 성공과 구분한다', async () => {
  for (const [status, kind] of [['DECLINED', 'declined'], ['PENDING', 'pending'], ['REVIEW_REQUIRED', 'review']]) { const s = setup(); s.server.attempt = status; assert.equal((await s.run()).kind, kind); }
  for (const [error, kind] of [['cancelled', 'cancelled'], ['mock_failed', 'failed']]) {
    const s = setup(); await s.flow.start(orderId); assert.equal((await s.flow.accept(s.back(`error=${error}`))).kind, kind); assert.equal(s.count('complete'), 0);
  }
  assert.equal(new Set(['paid', 'declined', 'pending', 'review', 'cancelled', 'failed', 'unconfirmed'].map(pgMockText)).size, 7);
});

test('다른 주소·위조·중복 복귀는 완료를 보내지 않고 기다리던 결제를 유지한다', async () => {
  const s = setup(); await assert.rejects(s.flow.accept(`owoolmall-dev://payments/pg-mock/return#transactionId=${id}&state=${'S'.repeat(43)}&code=${code}`));
  assert.equal(isPgMockReturn('owoolmall-dev://auth/kakao-mock/return#code=x'), false); assert.equal(isPgMockReturn('owoolmall-dev://payments/pg-mock/return#code=x'), true);
  await s.flow.start(orderId); const good = s.back();
  for (const bad of [good.replace('payments', 'auth'), good.replace('owoolmall-dev', 'https'), s.back(`code=${code}`, 'X'.repeat(43)), good.replace(id, 'X'.repeat(43)), `${good}&amountWon=1`, `${good}&code=${code}`,
    s.back('error=paid'), s.back('code=x'), good.replace('#', '?a=1#')]) await assert.rejects(s.flow.accept(bad), bad);
  assert.equal(s.count('complete'), 0); assert.equal((await s.flow.accept(good)).kind, 'pending'); await assert.rejects(s.flow.accept(good)); assert.equal(s.count('complete'), 1);
});

test('완료 응답을 잃으면 다시 보내지 않고 조회하며 저장된 결과만 재확인으로 적용한다', async () => {
  const paid = setup({ complete: async (_body, server) => { server.attempt = 'APPROVED'; server.order = 'PAID'; return offline(); } }); assert.equal((await paid.run()).kind, 'paid'); assert.equal(paid.count('complete'), 1);
  const s = setup({ complete: http(503), reconcile: async (_body, server) => { server.attempt = 'APPROVED'; server.order = 'PAID'; } });
  const result = await s.run(); assert.deepEqual([result.kind, result.attemptId], ['unconfirmed', attemptId]);
  assert.equal((await s.flow.reconcile(orderId, attemptId)).kind, 'paid'); assert.deepEqual(s.calls.find((call) => call.name === 'reconcile').body, { orderId, attemptId });
});

test('시작 응답을 잃으면 같은 요청 번호와 증명을 쓰고 취소 뒤에는 새로 만든다', async () => {
  let lost = true; const s = setup({ start: async () => { if (lost) { lost = false; return offline(); } } });
  await assert.rejects(s.flow.start(orderId)); await s.flow.start(orderId); assert.equal(s.calls[0].requestId, s.calls[1].requestId); assert.deepEqual(s.calls[0].body, s.calls[1].body);
  await s.flow.cancel(); await s.flow.start(orderId); assert.notEqual(s.calls.at(-1).requestId, s.calls[0].requestId); assert.notEqual(s.calls.at(-1).body.state, s.calls[0].body.state);
});

test('살아 있는 결제창·저장된 결과·제한·만료 로그인을 구분한다', async () => {
  await assert.rejects(setup({ start: http(409, { status: 'transaction_active', expiresAt: '2026-12-24T03:00:00.000Z' }) }).flow.start(orderId), /이전 결제창.*이후/);
  assert.deepEqual(await setup({ start: http(409, { status: 'reconcile_required', attemptId }) }).flow.start(orderId), { kind: 'unconfirmed', attemptId });
  await assert.rejects(setup({ start: http(429) }).flow.start(orderId), /잠시 후/); await assert.rejects(setup({ start: http(404) }).flow.start(orderId), /사용할 수 없/);
  const s = setup({ start: http(401) }); let expired = 0; s.api.onSessionExpired = () => { expired += 1; }; await assert.rejects(s.flow.start(orderId), CustomerApiError); assert.equal(expired, 1);
});

test('브라우저를 열지 못하면 서버 거래를 취소하고, 로그아웃 뒤 늦은 결과는 버린다', async () => {
  const broken = setup({}, async () => { throw new Error('no browser'); }); await assert.rejects(broken.flow.start(orderId), /브라우저/); assert.equal(broken.count('cancel'), 1);
  let release; const held = new Promise((resolve) => { release = resolve; }); const s = setup({ complete: () => held }); s.server.attempt = 'APPROVED'; s.server.order = 'PAID';
  const running = s.run(); while (!s.count('complete')) await new Promise((resolve) => { setTimeout(resolve, 2); }); s.flow.invalidate(); release(); assert.equal(await running, undefined);
});

test('취소 응답을 잃으면 다시 취소할 수 있고 서버가 이미 닫았으면 정리한다', async () => {
  let lost = true; const s = setup({ cancel: async () => { if (lost) { lost = false; return offline(); } } }); await s.flow.start(orderId); await assert.rejects(s.flow.cancel()); await s.flow.cancel(); assert.equal(s.count('cancel'), 2);
  const closed = setup({ cancel: http(409) }); await closed.flow.start(orderId); await closed.flow.cancel(); await closed.flow.start(orderId);
});

test('예약이 취소된 주문은 결제창을 열지 못한 까닭을 알린다', async () => {
  await assert.rejects(setup({ start: http(409, { status: 'pg_mock_conflict', reason: 'Reservation cancelled' }) }).flow.start(orderId), /예약이 취소되어/);
  await assert.rejects(setup({ start: http(409, { status: 'pg_mock_conflict' }) }).flow.start(orderId), /상태가 변경/);
});
