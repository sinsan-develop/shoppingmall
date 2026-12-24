import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Pool } from 'pg';
import { seedPgMockQa } from '../scripts/qa-m18-pg.ts';
import { createApp } from '../src/app.ts';

const origin = 'http://127.0.0.1:9091';
const token = () => randomBytes(32).toString('base64url');
const parts = (url) => Object.fromEntries(new URLSearchParams(new URL(url).hash.slice(1)));

test('PG 모의 브라우저 결제는 본인 주문을 서버 검증으로 한 번만 확정한다', { skip: !process.env.QA_PG_MOCK_DB_SYSTEM_ID }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pg-mock-http-')); t.after(() => rm(dir, { recursive: true, force: true }));
  Object.assign(process.env, { APP_ENV: 'development', PAYMENT_MODE: 'mock', API_HOST: '127.0.0.1', WEB_ORIGIN: origin, PG_MOCK_BROWSER_MODE: 'mock',
    QA_PG_MOCK_MANIFEST_PATH: path.join(dir, 'manifest.json'), QA_PG_MOCK_MANIFEST_KEY: token() });
  const seeded = await seedPgMockQa(process.env);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL }); t.after(() => pool.end());
  const app = await createApp(); t.after(() => app.close());
  const { PgMockService } = await import('../src/payments/pg-mock-service.ts');
  // 거래는 서버 메모리에만 있으므로 다시 준비하면 서버를 재시작한 것과 같다
  const restart = () => app.get(PgMockService).initialize();
  await restart(); await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
  const send = async (cookie, method, route, body, extra = {}) => {
    const response = await fetch(base + route, { method, headers: { origin, cookie: cookie ?? '', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, body: await response.json().catch(() => undefined) };
  };
  const signIn = async (email, role = 'customer') => (await send('', 'POST', '/auth/login', { email, password: seeded.password, role })).headers.get('set-cookie').split(';')[0];
  const a = await signIn(seeded.emails.customerA); const b = await signIn(seeded.emails.customerB);
  const addresses = {}; for (const cookie of [a, b]) addresses[cookie] = (await send(cookie, 'GET', '/customer/addresses')).body[0].id;
  const makeOrder = async (cookie, optionId = seeded.optionId) => {
    for (const item of (await send(cookie, 'GET', '/customer/cart')).body) await send(cookie, 'DELETE', `/customer/cart/items/${item.optionId}`);
    const put = await send(cookie, 'PUT', `/customer/cart/items/${optionId}`, { quantity: 1 }); assert.ok(put.status < 300, JSON.stringify(put.body));
    const held = await send(cookie, 'POST', '/customer/checkout/reservations', undefined, { 'idempotency-key': randomUUID() });
    assert.equal(held.status, 201, JSON.stringify(held.body));
    const made = await send(cookie, 'POST', '/customer/checkout/orders', { reservationId: held.body.id, addressId: addresses[cookie], selections: {}, expectedPayableWon: held.body.quote.totalWon }, { 'idempotency-key': randomUUID() });
    assert.equal(made.status, 201, JSON.stringify(made.body)); return made.body;
  };
  const begin = async (cookie, orderId, { client = 'web', requestId = randomUUID(), state = token(), verifier = token(), ...extra } = {}) => {
    const result = await send(cookie, 'POST', '/payments/pg-mock/start', { client, orderId, state, challenge: createHash('sha256').update(verifier).digest('base64url'), method: 'S256', ...extra }, { 'idempotency-key': requestId });
    return { ...result, proof: { requestId, state, verifier } };
  };
  const choose = async (started, outcome) => {
    const { transactionId, decisionTicket } = parts(started.body.authorizeUrl);
    const result = await send(undefined, 'POST', '/payments/pg-mock/decision', { transactionId, decisionTicket, outcome });
    assert.equal(result.status, 200, JSON.stringify(result.body)); assert.equal(result.headers.get('set-cookie'), null);
    const { state, code, error } = parts(result.body.returnUrl);
    return error ? { error } : { transactionId, state, code, verifier: started.proof.verifier };
  };
  const complete = (cookie, input) => send(cookie, 'POST', '/payments/pg-mock/complete', input);
  const reconcile = (cookie, orderId, attemptId) => send(cookie, 'POST', '/payments/pg-mock/reconcile', { orderId, attemptId });
  const status = async (cookie, id) => (await send(cookie, 'GET', `/customer/checkout/orders/${id}`)).body.status;
  const stock = async () => (await pool.query('SELECT on_hand_quantity AS n FROM inventory_levels WHERE option_id=$1', [seeded.optionId])).rows[0].n;
  const count = async (table, where, values) => (await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, values)).rows[0].n;
  const eventsOf = (attemptId) => count('payment_events', 'payment_attempt_id=$1', [attemptId]);
  const breakOn = async (table) => {
    await pool.query(`CREATE FUNCTION qa_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'qa fault'; END $$`);
    await pool.query(`CREATE TRIGGER qa_break BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION qa_break()`);
    return async () => { await pool.query(`DROP TRIGGER qa_break ON ${table}`); await pool.query('DROP FUNCTION qa_break()'); };
  };
  let order;

  await t.test('요청 조건이 틀리면 결제 시도를 만들지 않는다', async () => {
    order = await makeOrder(a);
    const seller = await signIn((await pool.query("SELECT i.identifier FROM account_identities i JOIN account_roles r ON r.account_id=i.account_id WHERE r.role='seller' LIMIT 1")).rows[0].identifier, 'seller');
    assert.equal((await begin('', order.id)).status, 401); assert.equal((await begin(seller, order.id)).status, 403);
    assert.equal((await begin(b, order.id)).status, 404); assert.equal((await begin(a, randomUUID())).status, 404);
    assert.equal((await begin(a, order.id, { amountWon: '1' })).status, 400); assert.equal((await begin(a, order.id, { requestId: 'x' })).status, 400);
    for (const route of ['start', 'decision', 'complete', 'cancel', 'reconcile']) {
      const bad = await send(a, 'POST', `/payments/pg-mock/${route}`, {}, { origin: 'http://evil.invalid' });
      assert.equal(bad.status, 403); assert.equal(bad.headers.get('cache-control'), 'no-store');
      assert.equal((await send(a, 'POST', `/payments/pg-mock/${route}`, {})).status, 400);
    }
    assert.equal(await count('payment_attempts', 'checkout_order_id=$1', [order.id]), 0);
  });

  await t.test('취소·실패·지연은 결제 사건을 만들지 않고 주문은 결제 대기로 남는다', async () => {
    for (const outcome of ['cancel', 'fail']) {
      const started = await begin(a, order.id); assert.equal(started.status, 200, JSON.stringify(started.body));
      assert.equal(started.body.attempt.amountWon, order.payableWon);
      assert.ok((await choose(started, outcome)).error); assert.equal(await eventsOf(started.body.attempt.id), 0);
    }
    const started = await begin(a, order.id); const done = await complete(a, await choose(started, 'delay'));
    assert.equal(done.status, 200); assert.deepEqual(done.body, { attempt: { ...started.body.attempt, status: 'PENDING' }, mockOnly: true });
    assert.equal(await eventsOf(started.body.attempt.id), 0); assert.equal(await status(a, order.id), 'PENDING_PAYMENT');
    assert.equal((await reconcile(a, order.id, started.body.attempt.id)).body.attempt.status, 'PENDING');
  });

  await t.test('거절은 시도만 닫고 새 결제를 허용한다', async () => {
    const started = await begin(a, order.id); const done = await complete(a, await choose(started, 'decline'));
    assert.equal(done.body.attempt.status, 'DECLINED'); assert.equal(await status(a, order.id), 'PENDING_PAYMENT');
    assert.equal((await begin(a, order.id, { requestId: started.proof.requestId })).status, 409);
  });

  await t.test('승인은 다른 고객·새 로그인으로 완료할 수 없고 동시에 보내도 한 번만 확정한다', async () => {
    const before = await stock(); const started = await begin(a, order.id, { client: 'android' }); const input = await choose(started, 'approve');
    const another = await signIn(seeded.emails.customerA);
    for (const cookie of [b, another]) assert.equal((await complete(cookie, input)).status, 409);
    assert.equal((await complete('', input)).status, 401); assert.equal((await complete(a, { ...input, amountWon: '1' })).status, 400);
    assert.equal(await status(a, order.id), 'PENDING_PAYMENT');
    const both = await Promise.all([complete(a, input), complete(a, input)]);
    assert.deepEqual(both.map((item) => item.status).sort(), [200, 409]);
    assert.equal(both.find((item) => item.status === 200).body.attempt.status, 'APPROVED');
    assert.equal(await status(a, order.id), 'PAID'); assert.equal(await stock(), before - 1); assert.equal(await eventsOf(started.body.attempt.id), 1);
    assert.equal(await count('order_status_events', "checkout_order_id=$1 AND status='PAID'", [order.id]), 1);
    assert.equal((await reconcile(a, order.id, started.body.attempt.id)).body.attempt.status, 'APPROVED'); assert.equal(await stock(), before - 1);
    assert.equal((await begin(a, order.id)).status, 409);
  });

  await t.test('결과가 저장된 뒤 반영이 실패하면 저장된 결과만 다시 적용한다', async () => {
    order = await makeOrder(a); const before = await stock(); const started = await begin(a, order.id); const input = await choose(started, 'approve');
    const repair = await breakOn('order_status_events');
    try { assert.equal((await complete(a, input)).status, 503); } finally { await repair(); }
    const { id } = started.body.attempt; assert.equal(await eventsOf(id), 1); assert.equal(await status(a, order.id), 'PENDING_PAYMENT'); assert.equal(await stock(), before);
    const blocked = await begin(a, order.id); assert.equal(blocked.status, 409); assert.deepEqual(blocked.body, { status: 'reconcile_required', attemptId: id });
    assert.equal((await reconcile(b, order.id, id)).status, 404); assert.equal((await reconcile(a, randomUUID(), id)).status, 404);
    const both = await Promise.all([reconcile(a, order.id, id), reconcile(a, order.id, id)]);
    assert.deepEqual(both.map((item) => [item.status, item.body.attempt.status]), [[200, 'APPROVED'], [200, 'APPROVED']]);
    assert.equal(await status(a, order.id), 'PAID'); assert.equal(await stock(), before - 1); assert.equal(await eventsOf(id), 1);
  });

  await t.test('결과 저장이 실패하면 승인을 지어내지 않고 서버 재시작 뒤에도 같은 요청 번호로 다시 결제한다', async () => {
    await restart();
    order = await makeOrder(a); const started = await begin(a, order.id); const input = await choose(started, 'approve');
    const repair = await breakOn('payment_events');
    try { assert.equal((await complete(a, input)).status, 503); } finally { await repair(); }
    assert.equal((await reconcile(a, order.id, started.body.attempt.id)).body.attempt.status, 'PENDING'); assert.equal((await complete(a, input)).status, 409);
    await restart(); assert.equal((await complete(a, input)).status, 409);
    const again = await begin(a, order.id, { requestId: started.proof.requestId }); assert.equal(again.body.attempt.id, started.body.attempt.id);
    assert.equal((await complete(a, await choose(again, 'approve'))).body.attempt.status, 'APPROVED'); assert.equal(await eventsOf(started.body.attempt.id), 1);
  });

  await t.test('같은 주문의 동시 시작은 시도 하나만 만들고 기존 모의 결제와 섞이지 않는다', async () => {
    order = await makeOrder(a); const both = await Promise.all([begin(a, order.id), begin(a, order.id)]);
    assert.deepEqual(both.map((item) => item.status).sort(), [200, 409]); assert.equal(await count('payment_attempts', 'checkout_order_id=$1', [order.id]), 1);
    const [started] = both.filter((item) => item.status === 200); const late = await begin(a, order.id);
    assert.deepEqual(late.body, { status: 'transaction_active', expiresAt: started.body.expiresAt });
    const simple = (requestId, testOutcome) => send(a, 'POST', `/customer/checkout/orders/${order.id}/payment-attempts`, { testOutcome }, { 'idempotency-key': requestId });
    assert.equal((await simple(started.proof.requestId, 'approve')).status, 409);
    const own = { transactionId: started.body.transactionId, state: started.proof.state, verifier: started.proof.verifier };
    assert.equal((await send(b, 'POST', '/payments/pg-mock/cancel', own)).status, 409); assert.deepEqual((await send(a, 'POST', '/payments/pg-mock/cancel', own)).body, { status: 'cancelled', mockOnly: true });
    const requestId = randomUUID(); const delayed = await simple(requestId, 'delay'); assert.equal(delayed.status, 201);
    assert.equal((await begin(a, order.id, { requestId })).status, 409); assert.equal((await reconcile(a, order.id, delayed.body.id)).status, 404);
    // PG 창에서 고르는 사이 기존 모의 결제가 먼저 확정되면 두 번째 승인은 반영하지 않는다
    const second = await begin(a, order.id); const input = await choose(second, 'approve'); assert.equal((await simple(randomUUID(), 'approve')).body.status, 'APPROVED');
    const before = await stock(); assert.notEqual((await complete(a, input)).body.attempt.status, 'APPROVED'); assert.equal(await stock(), before);
    assert.equal(await count('payment_events', "payment_attempt_id=$1 AND processing_status='REVIEW_REQUIRED'", [second.body.attempt.id]), 1);
  });

  await t.test('선택 뒤 주문이 만료되면 승인으로 처리하지 않는다', async () => {
    order = await makeOrder(b); const started = await begin(b, order.id); const input = await choose(started, 'approve'); const before = await stock();
    await pool.query("UPDATE checkout_orders SET created_at=now()-interval '1 hour',expires_at=now()-interval '1 minute' WHERE id=$1", [order.id]);
    assert.equal((await complete(b, input)).body.attempt.status, 'REVIEW_REQUIRED'); assert.equal(await stock(), before);
    assert.equal((await begin(b, order.id)).status, 409);
  });

  await t.test('등록되지 않은 상품의 주문은 시작할 수 없다', async () => {
    const other = (await pool.query(`SELECT o.id FROM product_options o JOIN product_revisions r ON r.id=o.revision_id
      JOIN inventory_levels i ON i.option_id=o.id WHERE o.id<>$1 AND r.shipping_mode='seller_direct' LIMIT 1`, [seeded.optionId])).rows[0];
    order = await makeOrder(a, other.id); assert.equal((await begin(a, order.id)).status, 404);
    assert.equal(await count('payment_attempts', 'checkout_order_id=$1', [order.id]), 0);
  });

  await t.test('기능이 꺼져 있으면 새 경로는 404이고 기존 조회는 그대로다', async () => {
    process.env.PG_MOCK_BROWSER_MODE = 'disabled';
    try {
      for (const route of ['start', 'decision', 'complete', 'cancel', 'reconcile']) assert.equal((await send(a, 'POST', `/payments/pg-mock/${route}`, {})).status, 404);
      assert.equal(await status(a, order.id), 'PENDING_PAYMENT');
    } finally { process.env.PG_MOCK_BROWSER_MODE = 'mock'; }
  });
});
