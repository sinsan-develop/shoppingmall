import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { PgMockRegistry } from '../src/payments/pg-mock-registry.ts';

const token = () => randomBytes(32).toString('base64url');
const s256 = (value) => createHash('sha256').update(value).digest('base64url');
const conflict = (error) => error.status === 409;
function setup({ prepare } = {}) {
  const clock = { now: 1_000_000 };
  const registry = new PgMockRegistry({ webOrigin: 'http://127.0.0.1:9091', now: () => clock.now });
  const proof = { state: token(), verifier: token() };
  const orderId = randomUUID(); const actor = { accountId: randomUUID(), sessionHash: 'session-a', requestId: randomUUID() };
  const attempt = { id: randomUUID(), status: 'PENDING', amountWon: 5000 };
  const prepared = [];
  const open = prepare ?? (async () => { prepared.push(1); return { attempt, providerOrderId: 'provider-order' }; });
  const body = (change = {}) => ({ client: 'web', orderId, state: proof.state, challenge: s256(proof.verifier), method: 'S256', ...change });
  const start = (change, who = {}) => registry.start(body(change), { ...actor, ...who }, open);
  const parts = (url) => Object.fromEntries(new URLSearchParams(new URL(url).hash.slice(1)));
  const decide = (started, outcome) => registry.decision({ transactionId: started.transactionId, decisionTicket: parts(started.authorizeUrl).decisionTicket, outcome });
  const completion = (returned, change = {}) => { const { transactionId, state, code } = parts(returned.returnUrl); return { transactionId, state, code, verifier: proof.verifier, ...change }; };
  const settled = [];
  const settle = async (flow) => { settled.push(flow.outcome); return { ...attempt, status: 'APPROVED' }; };
  return { registry, clock, proof, orderId, actor, attempt, prepared, start, parts, decide, completion, settled, settle };
}

test('승인 선택은 시작한 고객 세션의 증명으로 한 번만 처리하고 주소에는 결과·금액·주문이 없다', async () => {
  const s = setup(); const started = await s.start();
  assert.deepEqual(started.attempt, s.attempt); assert.equal(started.mockOnly, true); assert.equal(started.status, 'ready');
  assert.match(started.authorizeUrl, /^http:\/\/127\.0\.0\.1:9091\/payments\/pg-mock\/authorize#/);
  const returned = s.decide(started, 'approve');
  assert.match(returned.returnUrl, /^http:\/\/127\.0\.0\.1:9091\/payments\/pg-mock\/return#/);
  for (const url of [started.authorizeUrl, returned.returnUrl])
    for (const secret of [s.orderId, s.proof.verifier, s.actor.requestId, '5000', 'approve', s.attempt.id]) assert.ok(!url.includes(secret));
  assert.deepEqual(Object.keys(s.parts(returned.returnUrl)).sort(), ['code', 'state', 'transactionId']);
  const input = s.completion(returned);
  const [first, second] = await Promise.allSettled([s.registry.complete(input, s.actor, s.settle), s.registry.complete(input, s.actor, s.settle)]);
  assert.deepEqual(first.value, { attempt: { ...s.attempt, status: 'APPROVED' }, mockOnly: true });
  assert.ok(conflict(second.reason)); assert.deepEqual(s.settled, ['approve']);
  await assert.rejects(s.registry.complete(input, s.actor, s.settle), conflict);
});

test('Android는 고정 앱 주소로 돌아오고 취소·실패는 코드 없이 닫힌다', async () => {
  const s = setup();
  for (const [outcome, error] of [['cancel', 'cancelled'], ['fail', 'mock_failed']]) {
    const started = await s.start({ client: 'android' }, { requestId: randomUUID() });
    const returned = s.decide(started, outcome);
    assert.match(returned.returnUrl, /^owoolmall-dev:\/\/payments\/pg-mock\/return#/);
    assert.deepEqual(s.parts(returned.returnUrl), { transactionId: started.transactionId, state: s.proof.state, error });
    await assert.rejects(s.registry.complete({ transactionId: started.transactionId, state: s.proof.state, code: token(), verifier: s.proof.verifier }, s.actor, s.settle), conflict);
  }
  assert.deepEqual(s.settled, []);
});

test('다른 세션·계정·증명·코드로는 완료하지 못하고 원래 거래는 남는다', async () => {
  const s = setup(); const returned = s.decide(await s.start(), 'approve');
  for (const [change, who] of [[{ verifier: token() }], [{ state: token() }], [{ code: token() }], [{ transactionId: token() }],
    [{}, { sessionHash: 'session-b' }], [{}, { accountId: randomUUID() }]])
    await assert.rejects(s.registry.complete(s.completion(returned, change), { ...s.actor, ...who }, s.settle), conflict);
  await assert.rejects(s.registry.complete({ ...s.completion(returned), outcome: 'approve' }, s.actor, s.settle), (error) => error.status === 400);
  assert.deepEqual(s.settled, []);
  await s.registry.complete(s.completion(returned), s.actor, s.settle); assert.deepEqual(s.settled, ['approve']);
});

test('선택은 한 번이고 틀린 표로는 바꿀 수 없다', async () => {
  const s = setup(); const started = await s.start();
  assert.throws(() => s.registry.decision({ transactionId: started.transactionId, decisionTicket: token(), outcome: 'approve' }), conflict);
  assert.throws(() => s.decide(started, 'refund'), (error) => error.status === 400);
  s.decide(started, 'decline'); assert.throws(() => s.decide(started, 'approve'), conflict);
});

test('거래는 5분, 완료 코드는 60초 뒤에 쓸 수 없다', async () => {
  const s = setup(); const returned = s.decide(await s.start(), 'approve');
  s.clock.now += 60_000; await assert.rejects(s.registry.complete(s.completion(returned), s.actor, s.settle), conflict);
  const again = setup(); const started = await again.start(); again.clock.now += 300_000;
  assert.throws(() => again.decide(started, 'approve'), conflict);
});

test('같은 시작의 재시도는 같은 거래의 표만 바꾸고 다른 증명·키·세션은 만료 시각과 함께 거부한다', async () => {
  const s = setup(); const first = await s.start(); const second = await s.start();
  assert.equal(second.transactionId, first.transactionId); assert.deepEqual(second.attempt, first.attempt);
  assert.equal(s.prepared.length, 1);
  assert.throws(() => s.decide(first, 'approve'), conflict);
  for (const [change, who] of [[{ state: token() }], [{ challenge: token() }], [{ client: 'android' }], [{}, { requestId: randomUUID() }], [{}, { sessionHash: 'session-b' }]])
    await assert.rejects(s.start(change, who), (error) => conflict(error) && error.detail.status === 'transaction_active' && error.detail.expiresAt === first.expiresAt);
  s.decide(second, 'approve');
  await assert.rejects(s.start(), conflict);
});

test('같은 주문을 동시에 시작해도 시도는 한 번만 만들고 준비 실패 뒤에는 다시 시작할 수 있다', async () => {
  let release; let calls = 0; const held = new Promise((resolve) => { release = resolve; });
  const s = setup({ prepare: async () => { calls += 1; await held; if (calls === 1) throw new Error('database down'); return { attempt: { id: 'x', status: 'PENDING', amountWon: 1 }, providerOrderId: 'p' }; } });
  const first = s.start(); await assert.rejects(s.start(), conflict);
  release(); await assert.rejects(first, /database down/); assert.equal(calls, 1);
  assert.equal((await s.start()).status, 'ready');
});

test('취소는 본인 증명으로만 되고 처리 중이거나 끝난 결제는 취소하지 않는다', async () => {
  const s = setup(); const started = await s.start(); const own = { transactionId: started.transactionId, state: s.proof.state, verifier: s.proof.verifier };
  assert.throws(() => s.registry.cancel({ ...own, verifier: token() }, s.actor), conflict);
  assert.throws(() => s.registry.cancel(own, { ...s.actor, sessionHash: 'session-b' }), conflict);
  assert.deepEqual(s.registry.cancel(own, s.actor), { status: 'cancelled', mockOnly: true });
  assert.throws(() => s.decide(started, 'approve'), conflict);
  const next = await s.start({}, { requestId: randomUUID() }); const input = s.completion(s.decide(next, 'approve'));
  let release; const held = new Promise((resolve) => { release = resolve; });
  const running = s.registry.complete(input, s.actor, async () => { await held; return s.attempt; });
  assert.throws(() => s.registry.cancel({ ...own, transactionId: next.transactionId }, s.actor), conflict);
  s.clock.now += 600_000; await assert.rejects(s.start({}, { requestId: randomUUID() }), conflict);
  release(); await running;
  assert.throws(() => s.registry.cancel({ ...own, transactionId: next.transactionId }, s.actor), conflict);
});

test('처리 실패 뒤 같은 코드는 다시 쓰지 못하고 새 시작은 가능하다', async () => {
  const s = setup(); const input = s.completion(s.decide(await s.start(), 'approve'));
  await assert.rejects(s.registry.complete(input, s.actor, async () => { throw new Error('processor down'); }), /processor down/);
  await assert.rejects(s.registry.complete(input, s.actor, s.settle), conflict); assert.deepEqual(s.settled, []);
  assert.equal((await s.start({}, { requestId: randomUUID() })).status, 'ready');
});

test('고객은 5분에 10번까지만 시작할 수 있고 입력 형식이 틀리면 거부한다', async () => {
  const s = setup();
  for (const change of [{ client: 'ios' }, { orderId: 'x' }, { state: 'x' }, { challenge: 'x' }, { method: 'plain' }, { amountWon: 1 }])
    await assert.rejects(s.start(change), (error) => error.status === 400);
  await assert.rejects(s.start({}, { requestId: 'x' }), (error) => error.status === 400);
  for (let index = 0; index < 10; index += 1) await s.start();
  await assert.rejects(s.start(), (error) => error.status === 429);
  s.clock.now += 300_000; assert.equal((await s.start()).status, 'ready');
});
