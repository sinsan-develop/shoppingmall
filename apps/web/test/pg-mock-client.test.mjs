import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPgMockClient, parsePgMockAuthorize, parsePgMockReturn, PgMockHttpError, pgMockText } from '../lib/pg-mock-client.ts';

const origin = 'http://127.0.0.1:9091';
const id = 'T'.repeat(43); const code = 'C'.repeat(43); const ticket = 'D'.repeat(43); const orderId = randomUUID(); const attemptId = randomUUID();
const authorizeUrl = `${origin}/payments/pg-mock/authorize#transactionId=${id}&decisionTicket=${ticket}`;
const attempt = (status) => ({ id: attemptId, status, amountWon: 5000 });

function setup(answers = {}) {
  const calls = []; const server = { attempt: 'PENDING', order: 'PENDING_PAYMENT' };
  const send = async (path, options = {}) => {
    calls.push({ path, ...options });
    const name = path.split('/').at(-1); const answer = answers[name] && await answers[name](options.body, server);
    if (answer) return answer;
    if (name === 'start') return { status: 'ready', transactionId: id, attempt: attempt('PENDING'), authorizeUrl, expiresAt: new Date(Date.now() + 300000).toISOString(), mockOnly: true };
    if (name === 'complete' || name === 'reconcile') return { attempt: attempt(server.attempt), mockOnly: true };
    if (name === 'cancel') return { status: 'cancelled', mockOnly: true };
    if (name === attemptId) return attempt(server.attempt);
    if (name === orderId) return { id: orderId, status: server.order, payableWon: 5000 };
    throw new Error(`unexpected ${path}`);
  };
  const client = createPgMockClient({ webOrigin: origin, send, randomBytes: () => randomBytes(32), createKey: randomUUID,
    digest: async (text) => createHash('sha256').update(text).digest() });
  const count = (name) => calls.filter(({ path }) => path.endsWith(`/${name}`)).length;
  const returned = (change = {}) => ({ transactionId: id, state: calls.findLast(({ path }) => path.endsWith('/start')).body.state, code, ...change });
  const run = async () => { await client.start(orderId); return client.accept(returned()); };
  return { client, calls, server, count, returned, run };
}
const offline = async () => { throw new TypeError('fetch failed'); };
const http = (status, detail) => async () => { throw new PgMockHttpError(status, detail); };

test('결제창 주소와 복귀 주소는 정해진 경로와 항목만 받는다', () => {
  assert.deepEqual(parsePgMockAuthorize(authorizeUrl, origin), { transactionId: id, decisionTicket: ticket });
  const good = `${origin}/payments/pg-mock/return#transactionId=${id}&state=${'S'.repeat(43)}&code=${code}`;
  assert.deepEqual(parsePgMockReturn(good, origin), { transactionId: id, state: 'S'.repeat(43), code });
  assert.equal(parsePgMockReturn(good.replace(`code=${code}`, 'error=cancelled'), origin).error, 'cancelled');
  for (const bad of [good.replace('9091', '9099'), good.replace('/return', '/other'), good.replace('#', '?x=1#'), `${good}&amountWon=1`, `${good}&code=${code}`,
    good.replace(`code=${code}`, 'error=paid'), good.replace(`&code=${code}`, ''), good.replace('http://', 'http://user@')]) assert.throws(() => parsePgMockReturn(bad, origin), bad);
});

test('시도 승인과 주문 결제 완료를 모두 다시 확인해야 결제 완료로 표시한다', async () => {
  const s = setup(); s.server.attempt = 'APPROVED';
  assert.equal((await s.run()).kind, 'unconfirmed');
  s.server.order = 'PAID'; const done = await s.run();
  assert.equal(done.kind, 'paid'); assert.equal(done.order.status, 'PAID');
  const [start] = s.calls; assert.equal(start.body.challenge, createHash('sha256').update(s.calls.find(({ path }) => path.endsWith('/complete')).body.verifier).digest('base64url'));
  assert.ok(!JSON.stringify(start.body).includes('verifier')); assert.match(start.requestId, /^[0-9a-f-]{36}$/);
});

test('거절·지연·검토·취소·실패는 서로 다른 결과이고 성공으로 바뀌지 않는다', async () => {
  for (const [status, kind] of [['DECLINED', 'declined'], ['PENDING', 'pending'], ['REVIEW_REQUIRED', 'review']]) {
    const s = setup(); s.server.attempt = status; assert.equal((await s.run()).kind, kind);
  }
  for (const [error, kind] of [['cancelled', 'cancelled'], ['mock_failed', 'failed']]) {
    const s = setup(); await s.client.start(orderId); const { transactionId, state } = s.returned();
    assert.equal((await s.client.accept({ transactionId, state, error })).kind, kind); assert.equal(s.count('complete'), 0);
  }
  const texts = ['paid', 'declined', 'pending', 'review', 'cancelled', 'failed', 'unconfirmed'].map((kind) => pgMockText(kind)); assert.equal(new Set(texts).size, 7);
});

test('완료 응답을 잃으면 코드를 다시 보내지 않고 조회로 확인한다', async () => {
  const paid = setup({ complete: async (_body, server) => { server.attempt = 'APPROVED'; server.order = 'PAID'; return offline(); } });
  assert.equal((await paid.run()).kind, 'paid'); assert.equal(paid.count('complete'), 1);
  const unknown = setup({ complete: http(503) }); const result = await unknown.run();
  assert.deepEqual([result.kind, result.attemptId], ['unconfirmed', attemptId]); assert.equal(unknown.count('reconcile'), 0);
  const down = setup({ complete: offline, [attemptId]: offline }); assert.equal((await down.run()).kind, 'unconfirmed');
});

test('서버 처리 재확인은 저장된 결과를 적용한 뒤 조회한 상태만 알린다', async () => {
  const s = setup({ reconcile: async (_body, server) => { server.attempt = 'APPROVED'; server.order = 'PAID'; } });
  assert.equal((await s.client.reconcile(orderId, attemptId)).kind, 'paid'); assert.deepEqual(s.calls[0].body, { orderId, attemptId });
  assert.equal((await setup().client.reconcile(orderId, attemptId)).kind, 'pending');
  await assert.rejects(setup({ reconcile: offline }).client.reconcile(orderId, attemptId));
});

test('시작 응답을 잃으면 같은 요청 번호와 증명으로, 끝난 뒤에는 새 번호로 시작한다', async () => {
  let lost = true; const s = setup({ start: async () => { if (lost) { lost = false; return offline(); } } });
  await assert.rejects(s.client.start(orderId)); await s.client.start(orderId);
  assert.equal(s.calls[1].requestId, s.calls[0].requestId); assert.deepEqual(s.calls[1].body, s.calls[0].body);
  await s.client.cancel(); await s.client.start(orderId); const last = s.calls.at(-1);
  assert.notEqual(last.requestId, s.calls[0].requestId); assert.notEqual(last.body.state, s.calls[0].body.state);
});

test('살아 있는 다른 결제창과 저장된 결과는 구분해 안내한다', async () => {
  const active = setup({ start: http(409, { status: 'transaction_active', expiresAt: '2026-12-24T03:00:00.000Z' }) });
  await assert.rejects(active.client.start(orderId), /이전 결제창이 아직 열려 있습니다.*이후/);
  const stored = setup({ start: http(409, { status: 'reconcile_required', attemptId }) });
  assert.deepEqual(await stored.client.start(orderId), { kind: 'unconfirmed', attemptId });
  await assert.rejects(setup({ start: http(429) }).client.start(orderId), /잠시 후/); await assert.rejects(setup({ start: http(401) }).client.start(orderId), /로그인/);
});

test('위조되거나 늦은 복귀는 완료를 보내지 않고 기다리던 결제를 유지한다', async () => {
  const s = setup(); await assert.rejects(s.client.accept({ transactionId: id, state: 'S'.repeat(43), code }));
  await s.client.start(orderId);
  for (const change of [{ state: 'X'.repeat(43) }, { transactionId: 'X'.repeat(43) }, { code: 'x' }, { outcome: 'approve' }]) await assert.rejects(s.client.accept(s.returned(change)));
  assert.equal(s.count('complete'), 0); await assert.rejects(s.client.start(orderId));
  s.client.invalidate(); await assert.rejects(s.client.accept(s.returned())); assert.equal(s.count('complete'), 0);
  let release; const held = new Promise((resolve) => { release = resolve; }); const late = setup({ complete: () => held }); late.server.attempt = 'APPROVED'; late.server.order = 'PAID';
  const running = late.run(); await new Promise((resolve) => { setTimeout(resolve, 5); }); late.client.invalidate(); release(); assert.equal(await running, undefined);
});

test('취소는 서버에서 닫고, 연결이 끊기면 다시 취소할 수 있게 남긴다', async () => {
  let lost = true; const s = setup({ cancel: async () => { if (lost) { lost = false; return offline(); } } });
  await s.client.start(orderId); await assert.rejects(s.client.cancel()); await s.client.cancel(); await s.client.cancel(); assert.equal(s.count('cancel'), 2);
  const closed = setup({ cancel: http(409) }); await closed.client.start(orderId); await closed.client.cancel(); await closed.client.start(orderId);
});

// 화면은 개발 표시가 켜진 묶음으로 실제 React 동작을 본다
test('운영자가 취소한 예약은 결제할 수 없다고 알리고 모르는 까닭은 기존 안내를 쓴다', async () => {
  for (const [reason, words] of [['Reservation cancelled', /재고 예약이 취소되어 결제할 수 없습니다/], [undefined, /주문·결제 상태가 변경됐습니다/]])
    await assert.rejects(() => setup({ start: http(409, { status: 'pg_mock_conflict', reason }) }).client.start(orderId), words);
});

const localRequire = createRequire(import.meta.url); const mobileRequire = createRequire(new URL('../../mobile/package.json', import.meta.url));
async function screen(t, href) {
  const { build } = mobileRequire('esbuild'); const React = localRequire('react'); const { act, create } = mobileRequire('react-test-renderer');
  const bundle = await build({ stdin: { contents: 'export * from "./components/PgMockPayment";', resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'tsx' }, bundle: true, write: false, platform: 'node',
    format: 'cjs', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], define: { 'process.env.NODE_ENV': '"development"', 'process.env.NEXT_PUBLIC_ENABLE_PG_MOCK_BROWSER': '"1"', 'process.env.NEXT_PUBLIC_API_ORIGIN': 'undefined' } });
  const mod = { exports: {} }; new Function('require', 'module', 'exports', bundle.outputFiles[0].text)(localRequire, mod, mod.exports);
  const state = { redirects: [], requests: [], answers: {}, listeners: new Set(), popup: { closed: false, location: { replace: (url) => { state.popup.url = url; } }, close() { this.closed = true; } }, blocked: false };
  const location = { origin, pathname: new URL(href).pathname, href, replace: (url) => state.redirects.push(url) };
  const previous = { window: globalThis.window, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { location, history: { replaceState: (_state, _title, path) => { location.href = origin + path; } }, open: () => (state.blocked ? null : state.popup),
    addEventListener: (_name, listener) => state.listeners.add(listener), removeEventListener: (_name, listener) => state.listeners.delete(listener), setInterval, clearInterval, opener: null };
  globalThis.fetch = async (url, init = {}) => { const path = new URL(url).pathname; state.requests.push({ path, body: init.body && JSON.parse(init.body) }); return Response.json(state.answers[path.split('/').at(-1)] ?? {}); };
  let tree; t.after(async () => { if (tree) await act(() => tree.unmount()); Object.assign(globalThis, { window: previous.window, fetch: previous.fetch, IS_REACT_ACT_ENVIRONMENT: previous.act }); });
  const show = (name, props) => act(async () => { tree = create(React.createElement(React.StrictMode, null, React.createElement(mod.exports[name], props))); });
  const button = (label) => tree.root.findAllByType('button').find((node) => [node.props.children].flat().join('') === label);
  // 증명 계산은 실제 비동기라 결제창 주소가 열릴 때까지 기다린다
  const opened = async () => { for (let i = 0; i < 50 && !state.popup.url; i += 1) await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 10); }); }); };
  return { opened, state, location, act, show, button, tree: () => tree, text: () => JSON.stringify(tree.toJSON()) };
}

test('결제창은 주소의 증명을 지우고 고른 결과를 한 번만 보낸다', async (t) => {
  const s = await screen(t, authorizeUrl); const back = `owoolmall-dev://payments/pg-mock/return#transactionId=${id}&state=${'S'.repeat(43)}&code=${code}`;
  s.state.answers.decision = { returnUrl: back, mockOnly: true }; await s.show('PgMockAuthorize');
  assert.equal(s.location.href, `${origin}/payments/pg-mock/authorize`); assert.equal(s.state.requests.length, 0);
  for (const label of ['모의 승인', '모의 거절', '모의 지연', '모의 취소', '모의 실패']) assert.equal(s.button(label).props.disabled, false);
  await s.act(async () => { s.button('모의 승인').props.onClick(); s.button('모의 거절').props.onClick(); });
  assert.deepEqual(s.state.requests.map(({ body }) => body), [{ transactionId: id, decisionTicket: ticket, outcome: 'approve' }]);
  assert.deepEqual(s.state.redirects, [back]); assert.equal(s.tree().root.findByType('a').props.href, back);
});

test('결제창은 허용되지 않은 복귀 주소로 이동하지 않는다', async (t) => {
  const s = await screen(t, authorizeUrl); s.state.answers.decision = { returnUrl: `https://evil.invalid/#code=${code}`, mockOnly: true }; await s.show('PgMockAuthorize');
  await s.act(async () => s.button('모의 승인').props.onClick()); assert.deepEqual(s.state.redirects, []); assert.match(s.text(), /다시 시작/);
});

test('장바구니 결제 버튼은 결제창을 열고 원래 창의 복귀만 받아 조회한 주문을 알린다', async (t) => {
  const s = await screen(t, `${origin}/cart`); const seen = { busy: [], orders: [] };
  Object.assign(s.state.answers, { start: { status: 'ready', transactionId: id, attempt: attempt('PENDING'), authorizeUrl, expiresAt: new Date(Date.now() + 300000).toISOString(), mockOnly: true },
    complete: { attempt: attempt('APPROVED'), mockOnly: true }, [attemptId]: attempt('APPROVED'), [orderId]: { id: orderId, status: 'PAID', payableWon: 5000 }, cancel: { status: 'cancelled' } });
  await s.show('PgMockPayment', { orderId, disabled: false, onBusy: (value) => seen.busy.push(value), onOrder: (order, message) => seen.orders.push([order.status, message]) });
  s.state.blocked = true; await s.act(async () => s.button('PG 브라우저 모의 결제').props.onClick()); assert.match(s.text(), /팝업을 허용/); assert.equal(s.state.requests.length, 0);
  s.state.blocked = false; await s.act(async () => s.button('PG 브라우저 모의 결제').props.onClick()); await s.opened(); assert.equal(s.state.popup.url, authorizeUrl); assert.ok(s.button('결제창 닫고 취소'));
  const data = { transactionId: id, state: s.state.requests[0].body.state, code }; const emit = (event) => s.act(async () => { for (const listener of s.state.listeners) listener(event); });
  await emit({ origin, source: {}, data }); await emit({ origin: 'http://evil.invalid', source: s.state.popup, data }); assert.equal(s.state.requests.length, 1);
  await emit({ origin, source: s.state.popup, data }); assert.deepEqual(seen.orders, [['PAID', pgMockText('paid')]]); assert.equal(s.state.popup.closed, true); assert.equal(seen.busy.at(-1), false);
});

test('사용자가 결제창을 닫으면 서버 거래를 취소하고 다시 결제할 수 있다', async (t) => {
  const s = await screen(t, `${origin}/cart`); Object.assign(s.state.answers, { cancel: { status: 'cancelled' }, start: { status: 'ready', transactionId: id, attempt: attempt('PENDING'), authorizeUrl, expiresAt: new Date(Date.now() + 300000).toISOString(), mockOnly: true } });
  await s.show('PgMockPayment', { orderId, disabled: false, onBusy() {}, onOrder() {} }); await s.act(async () => s.button('PG 브라우저 모의 결제').props.onClick()); await s.opened();
  s.state.popup.closed = true; await s.act(async () => { await new Promise((resolve) => { setTimeout(resolve, 700); }); });
  assert.ok(s.state.requests.some(({ path }) => path.endsWith('/cancel'))); assert.equal(s.button('PG 브라우저 모의 결제').props.disabled, false); assert.match(s.text(), /취소했습니다/);
});
