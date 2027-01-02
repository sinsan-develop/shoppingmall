import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AuthRepository } from '../src/auth/repository.ts';
import { CatalogController } from '../src/catalog/controller.ts';
import { ProductReviews } from '../src/catalog/product-reviews.ts';
import { CustomerCartController } from '../src/checkout/cart.controller.ts';
import { AdminReservationController, CustomerReservationController } from '../src/checkout/reservation.controller.ts';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';
import { CustomerEngagement } from '../src/customer/engagement.ts';
import { InventoryService } from '../src/inventory/service.ts';
import { CustomerOrderController } from '../src/orders/customer.controller.ts';
import { PgMockRegistry } from '../src/payments/pg-mock-registry.ts';
import { PgMockService } from '../src/payments/pg-mock-service.ts';
import { startPaymentAttempt } from '../src/payments/service.ts';

const [accountId, reservationId, orderId, optionId, productId] = Array.from({ length: 5 }, () => randomUUID());
const origin = 'http://127.0.0.1:9091';

/** 질의 글의 일부로 정한 행을 돌려준다. 정하지 않은 질의는 빈 결과다. */
function fakePool(...answers) {
  const sent = [];
  const query = async (sql, values) => {
    sent.push(sql);
    const rows = answers.find(([part]) => sql.includes(part))?.[1] ?? [];
    const found = typeof rows === 'function' ? rows(sql, values) : rows;
    return { rows: found, rowCount: found.length };
  };
  return { sent, query, connect: async () => ({ query, release() {} }) };
}
const request = (extra = {}) => ({ headers: { cookie: 'sm_session=test-only-session', origin,
  'idempotency-key': randomUUID(), ...extra }, socket: { localAddress: '127.0.0.1' } });
const signIn = (t, role, sellerId) => t.mock.method(AuthRepository.prototype, 'getSession',
  async () => ({ accountId, role, ...(sellerId ? { sellerId } : {}) }));
function setEnv(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
}
async function refusal(run) {
  try { await run(); } catch (error) {
    assert.equal(typeof error.getStatus, 'function', `unhandled: ${error.message}`);
    return [error.getStatus(), error.getResponse()];
  }
  return assert.fail('must be refused');
}
const reservation = (status) => [{ id: reservationId, account_id: accountId, status,
  expires_at: new Date(Date.now() + 600_000), end_reason: null }];
const held = (status, pending, extra = []) => fakePool(['FROM accounts', [{ id: accountId }]], ...extra,
  ["status='PENDING_PAYMENT'", pending ? [{ id: orderId }] : []], ['AS due', [{ due: false }]],
  ['AS valid', [{ valid: true }]], ['FROM checkout_reservations', reservation(status)]);

test('고객 예약에는 그 예약으로 만든 결제 대기 주문 번호가 들어 있다', async () => {
  const pendingOrderId = async (status, pending) =>
    (await new CheckoutReservations(held(status, pending)).get(accountId, reservationId)).pendingOrderId;
  assert.equal(await pendingOrderId('ACTIVE', true), orderId);
  assert.equal(await pendingOrderId('ACTIVE', false), null);
  assert.equal(await pendingOrderId('CANCELLED', true), null);
  const again = await new CheckoutReservations(held('ACTIVE', true)).start(accountId, randomUUID());
  assert.equal(again.pendingOrderId, orderId);
});

test('결제 대기 주문이 있는 예약은 고객도 운영자도 풀 수 없고 까닭을 알린다', async (t) => {
  const expected = [409, { status: 'reservation_conflict', reason: 'Pending order exists' }];
  const pool = held('ACTIVE', true);
  signIn(t, 'customer');
  assert.deepEqual(await refusal(() => new CustomerReservationController({ getPool: () => pool })
    .release(request(), reservationId)), expected);
  signIn(t, 'admin');
  assert.deepEqual(await refusal(() => new AdminReservationController({ getPool: () => pool })
    .cancel(request(), reservationId, { reason: '출고 불가' })), expected);
});

test('이미 끝난 예약을 운영자가 다시 취소하면 성공으로 답하지 않는다', async (t) => {
  signIn(t, 'admin');
  for (const status of ['CANCELLED', 'RELEASED', 'EXPIRED', 'CONSUMED']) {
    assert.deepEqual(await refusal(() => new AdminReservationController({ getPool: () => held(status, false) })
      .cancel(request(), reservationId, { reason: '새 사유' })),
    [409, { status: 'reservation_conflict', reason: 'Reservation already ended' }]);
  }
});

test('내 예약 때문에 담기·빼기가 막히면 기존 409 본문에 까닭만 더한다', async (t) => {
  signIn(t, 'customer');
  const cart = new CustomerCartController({ getPool: () => fakePool(['FROM accounts', [{ id: accountId }]],
    ['FROM checkout_reservations', [{}]]) });
  const expected = [409, { message: 'Conflict', statusCode: 409, reason: 'Active reservation exists' }];
  assert.deepEqual(await refusal(() => cart.set(request(), optionId, { quantity: 1 })), expected);
  assert.deepEqual(await refusal(() => cart.remove(request(), optionId)), expected);
});

test('배송할 수 없는 지역이면 주문 거절에 까닭이 붙고 다른 거절은 그대로다', async (t) => {
  signIn(t, 'customer');
  const body = { reservationId, addressId: randomUUID(), expectedPayableWon: 1000, selections: {} };
  const submit = (message) => refusal(() => new CustomerOrderController({ getPool: () => ({
    connect: async () => { throw new Error(message); } }) }).submit(request(), body, { status() {} }));
  assert.deepEqual(await submit('Delivery unavailable'),
    [409, { status: 'order_conflict', reason: 'Shipping unavailable' }]);
  assert.deepEqual(await submit('Order conflict'), [409, { status: 'order_conflict' }]);
});

const payable = (holdStatus, prior = []) => fakePool(['FROM accounts', [{ id: accountId }]],
  ['FROM checkout_reservations', [{ status: holdStatus }]],
  ['INSERT INTO payment_attempts', [{ id: randomUUID() }]],
  ['FROM payment_attempts WHERE checkout_order_id=$1 AND idempotency_key=$2', prior],
  ['FROM checkout_orders', [{ id: orderId, reservationId, payableWon: 1000, status: 'PENDING_PAYMENT',
    current: true, open: true, registered: true }]]);

test('판매중지로 예약이 취소된 주문은 결제를 시작하지 않는다', async (t) => {
  setEnv(t, { NODE_ENV: 'test', APP_ENV: 'development', PAYMENT_MODE: 'mock', API_HOST: '127.0.0.1' });
  signIn(t, 'customer');
  const pool = payable('CANCELLED');
  assert.deepEqual(await refusal(() => new CustomerOrderController({ getPool: () => pool })
    .startPayment(request(), orderId, { testOutcome: 'approve' }, { status() {} })),
  [409, { status: 'payment_conflict', reason: 'Reservation cancelled' }]);
  assert.equal(pool.sent.some((sql) => sql.includes('INSERT INTO payment_attempts')), false);
  assert.equal((await startPaymentAttempt(payable('ACTIVE'), accountId, orderId, randomUUID(), 'approve')).status, 'PENDING');
});

test('취소되기 전에 보낸 결제 시도는 같은 요청 번호로 다시 물으면 그대로 돌려준다', async (t) => {
  setEnv(t, { APP_ENV: 'development', PAYMENT_MODE: 'mock' });
  const key = randomUUID();
  const first = payable('ACTIVE');
  let requestFingerprint;
  const connect = first.connect;
  first.connect = async () => { const client = await connect(); return { ...client, query: (sql, values) => {
    if (sql.includes('INSERT INTO payment_attempts')) requestFingerprint = values[5];
    return client.query(sql, values);
  } }; };
  await startPaymentAttempt(first, accountId, orderId, key, 'approve');
  const prior = { id: randomUUID(), status: 'PENDING', requestedWon: 1000, requestFingerprint };
  assert.equal((await startPaymentAttempt(payable('CANCELLED', [prior]), accountId, orderId, key, 'approve')).id, prior.id);
});

test('PG 모의 결제창도 예약이 취소된 주문으로는 열리지 않는다', async () => {
  const start = (pool) => {
    const service = new PgMockService({ getPool: () => pool });
    service.customer = async () => ({ registry: new PgMockRegistry({ webOrigin: origin }),
      binding: { productIds: [productId] }, pool, actor: { accountId, sessionHash: 'a' } });
    return service.start({ client: 'web', orderId, state: 'a'.repeat(43), challenge: 'b'.repeat(43), method: 'S256' }, request());
  };
  await assert.rejects(start(payable('CANCELLED')), (error) => {
    assert.deepEqual([error.status, error.detail],
      [409, { status: 'pg_mock_conflict', reason: 'Reservation cancelled' }]);
    return true;
  });
  assert.equal((await start(payable('ACTIVE'))).status, 'ready');
});

test('재입고 신청은 상품 화면처럼 예약된 수량을 뺀 수량으로 품절을 판단한다', async () => {
  const add = (sellable, reserved) => new CustomerEngagement(fakePool(
    ['FROM product_sale_stop_requests', []], ['FROM products', [{ id: productId }]],
    ['INSERT INTO restock_subscriptions', [{ id: reservationId }]], ['SELECT o.name', [{ name: '500g' }]],
    ['FROM checkout_reservation_lines', [{ quantity: reserved }]],
    ['FROM inventory_levels', [{ sellable_quantity: sellable }]],
  )).addRestockSubscription({ accountId, role: 'customer' }, productId, optionId);
  assert.equal((await add(2, 2)).status, 'active');
  assert.equal((await add(0, 0)).status, 'active');
  await assert.rejects(add(3, 2), /Option available/);
});

test('예약으로 품절이던 옵션도 재고가 늘면 재입고 신청을 찾아 알린다', async () => {
  const askedRestock = async (sellable, reserved, target = 9) => {
    const pool = fakePool(['FROM checkout_reservation_lines', [{ quantity: reserved }]],
      ['SELECT q.option_id', [{ option_id: optionId, product_id: productId, option_name: '500g' }]],
      ['FROM inventory_levels', [{ on_hand_quantity: target, sellable_quantity: sellable }]],
      ['SELECT target_on_hand', [{ target_on_hand: target, status: 'pending' }]],
      ['FROM product_publications', [{}]]);
    await new InventoryService(pool).approveIncrease({ accountId, role: 'admin' }, randomUUID());
    return pool.sent.some((sql) => sql.includes('FROM restock_subscriptions'));
  };
  assert.equal(await askedRestock(3, 3), true);
  assert.equal(await askedRestock(0, 0), true);
  assert.equal(await askedRestock(3, 1), false);
  assert.equal(await askedRestock(0, 3, 3), false, '늘어난 수량도 모두 예약 중이면 아직 살 수 없다');
});

test('대표 사진이 정확히 한 장이 아니면 승인을 요청할 수 없다', async (t) => {
  const sellerId = randomUUID();
  signIn(t, 'seller', sellerId);
  const submit = (thumbnails, options = 1) => new CatalogController({ getPool: () => fakePool(
    ['FOR UPDATE OF r', [{ seller_id: sellerId, status: 'draft' }]], ['AS thumbnails', [{ thumbnails, options }]],
  ) }).submitProductDraft(request(), productId, randomUUID());
  for (const count of [0, 2]) assert.deepEqual(await refusal(() => submit(count)),
    [409, { status: 'invalid_proposal', reason: 'Exactly one primary image required' }]);
  assert.deepEqual(await refusal(() => submit(1, 0)),
    [400, { status: 'invalid_proposal', reason: 'Thumbnail and option required' }]);
  assert.equal((await submit(1)).status, 'pending');
});

test('상품 승인 거절은 모두 까닭이 있는 409로 답한다', async (t) => {
  setEnv(t, { ENABLE_LOCAL_UPLOAD: '1', SHOPPINGMALL_UPLOAD_ROOT: process.platform === 'win32'
    ? 'C:\\shoppingmall-upload-reasons' : '/shoppingmall-upload-reasons' });
  signIn(t, 'admin');
  const approve = (error) => {
    t.mock.method(ProductReviews.prototype, 'approve', async () => { throw error; });
    return refusal(() => new CatalogController({ getPool: () => fakePool() })
      .approveProposal(request(), randomUUID(), {}));
  };
  for (const [error, reason] of [
    [new Error('Cannot remove option with stock'), 'Removed option has stock'],
    [new Error('Revision stock must start empty'), 'Revision stock must start empty'],
    [Object.assign(new Error('no such file'), { code: 'ENOENT' }), 'Image file missing'],
    [new Error('Active product reservation'), 'Active product reservation'],
  ]) assert.deepEqual(await approve(error), [409, { status: 'approval_rejected', reason }]);
});
