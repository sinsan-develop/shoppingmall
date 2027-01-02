import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AuthRepository } from '../src/auth/repository.ts';
import { AdminFulfillmentController } from '../src/fulfillment/admin.controller.ts';
import { SellerFulfillmentController } from '../src/fulfillment/seller.controller.ts';
import { AdminRefundController } from '../src/refunds/admin.controller.ts';
import { CustomerRefundController } from '../src/refunds/customer.controller.ts';
import { getAdminRefundCase, getCustomerRefundCase, listAdminRefundCases } from '../src/refunds/service.ts';

const [accountId, sellerId, orderId, shipmentId, optionId, caseId, attemptId, eventId] =
  Array.from({ length: 8 }, () => randomUUID());

// 질의문에 맞는 첫 답을 돌려주는 가짜 연결. 실제 DB 동작은 *-db.test.mjs에서 확인한다.
function fakePool(answers) {
  const queries = [];
  const query = async (sql, values = []) => {
    queries.push({ sql, values });
    const found = answers.find(([pattern]) => pattern.test(sql));
    const rows = found ? (typeof found[1] === 'function' ? found[1]() : found[1]) : [];
    return { rows, rowCount: rows.length };
  };
  return { queries, query, connect: async () => ({ query, release() {} }) };
}

function signIn(context, role) {
  context.mock.method(AuthRepository.prototype, 'getSession', async () => ({ accountId, role,
    ...(role === 'seller' ? { sellerId } : {}) }));
}

const request = (over = {}) => ({ headers: { cookie: 'sm_session=unit', origin: 'http://127.0.0.1:9091',
  'idempotency-key': randomUUID() }, socket: { localAddress: '127.0.0.1' }, ...over });

async function rejection(work) {
  try { await work(); } catch (error) { return [error.getStatus?.(), error.getResponse?.()]; }
  return assert.fail('expected a rejection');
}

function mockRefundEnvironment(context, over = {}) {
  const previous = {};
  for (const [key, value] of Object.entries({ APP_ENV: 'development', PAYMENT_MODE: 'mock',
    API_HOST: '127.0.0.1', ...over })) { previous[key] = process.env[key]; process.env[key] = value; }
  context.after(() => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
}

async function refundRange(filters) {
  const pool = fakePool([[/FROM accounts/, [{ id: accountId }]]]);
  await listAdminRefundCases(pool, accountId, filters);
  return pool.queries.at(-1).values.map((value) => value.toISOString());
}

test('admin refund dates are whole Korean days including the end date', async () => {
  assert.deepEqual(await refundRange({ from: '2027-01-02', to: '2027-01-02' }),
    ['2027-01-01T15:00:00.000Z', '2027-01-02T15:00:00.000Z']);
  assert.deepEqual(await refundRange({ from: '2026-12-31' }), ['2026-12-30T15:00:00.000Z']);
  assert.deepEqual(await refundRange({ to: '2026-12-31' }), ['2026-12-31T15:00:00.000Z']);
});

test('admin refund times with a clock keep their exact exclusive range', async () => {
  const [from, to] = ['2027-01-02T00:00:00.000Z', '2027-01-02T06:00:00.000Z'];
  assert.deepEqual(await refundRange({ from, to }), [from, to]);
  await assert.rejects(refundRange({ from, to: from }), /Invalid refund request/);
});

test('admin refund dates reject reversed and malformed days', async () => {
  for (const filters of [{ from: '2027-01-03', to: '2027-01-02' }, { to: '2027-13-01' }])
    await assert.rejects(refundRange(filters), /Invalid refund request/);
});

const refundBody = { shipmentOrderId: shipmentId, lines: [{ optionId, quantity: 1 }],
  reasonCode: 'customer_request', reason: '취소 요청' };
const customerRequestAnswers = (fulfillmentStatus, prior = []) => [
  [/FROM accounts/, [{ id: accountId }]],
  [/FROM checkout_orders WHERE id/, [{ accountId, status: 'PAID' }]],
  [/request_fingerprint AS/, prior],
  [/FROM shipment_orders/, [{ status: 'PAID' }]],
  [/FROM shipment_fulfillments/, [{ status: fulfillmentStatus }]],
];

test('a customer cannot request a pre-shipment refund after the shipment left', async (context) => {
  signIn(context, 'customer');
  const pool = fakePool(customerRequestAnswers('SHIPPED'));
  const controller = new CustomerRefundController({ getPool: () => pool });
  assert.deepEqual(await rejection(() => controller.create(request(), orderId, refundBody, { status() {} })),
    [409, { status: 'refund_conflict', reason: 'Shipment already shipped' }]);
  assert.equal(pool.queries.some(({ sql }) => /INSERT/.test(sql)), false);
  const order = pool.queries.map(({ sql }) => sql).filter((sql) => /FOR UPDATE/.test(sql))
    .map((sql) => /FROM (\w+)/.exec(sql)[1]);
  assert.deepEqual(order, ['checkout_orders', 'refund_cases', 'shipment_orders', 'shipment_fulfillments']);
});

test('other refund conflicts keep their body without a reason', async (context) => {
  signIn(context, 'customer');
  const pool = fakePool(customerRequestAnswers('READY', [{ id: caseId, requestFingerprint: 'other' }]));
  const controller = new CustomerRefundController({ getPool: () => pool });
  assert.deepEqual(await rejection(() => controller.create(request(), orderId, refundBody, { status() {} })),
    [409, { status: 'refund_conflict' }]);
});

test('the customer sees the decision reason only for a rejected refund', async () => {
  for (const [status, expected] of [['REJECTED', '이미 포장을 마쳤습니다'], ['REFUNDED', null], ['PROCESSING', null]]) {
    const pool = fakePool([
      [/SELECT 1 FROM refund_cases/, [{}]],
      [/decision_reason/, [{ decisionReason: '이미 포장을 마쳤습니다' }]],
      [/FROM refund_cases c WHERE/, [{ id: caseId, status, amountFinal: true }]],
    ]);
    const view = await getCustomerRefundCase(pool, accountId, orderId, caseId);
    assert.equal(view.decisionReason, expected, status);
  }
});

// 결과는 이미 받았지만 화면에 반영되기 전에 멈춘 환불
function stuckRefund({ status = 'PROCESSING', postShipmentClaimId = null } = {}) {
  let current = status;
  return fakePool([
    [/^COMMIT/, () => { current = 'REFUNDED'; return []; }],
    [/FROM account_roles/, [{}]],
    [/pre_shipment_evidence/, [{ postShipmentClaimId }]],
    [/FROM refund_attempts a\s+JOIN refund_cases c/, [{ attemptId, provider: 'mock' }]],
    [/SELECT id FROM refund_events/, [{ id: eventId }]],
    [/FROM refund_events e JOIN/, [{ caseId, shipmentId, orderId, decisionBy: accountId }]],
    [/FROM shipment_orders/, [{ status: 'PAID' }]],
    [/FROM shipment_fulfillments/, [{ status: 'READY' }]],
    [/requester_account_id/, [{ id: caseId, status: 'PROCESSING', orderId, shipmentId }]],
    [/FROM refund_events WHERE id/, [{ id: eventId, attemptId, processingStatus: 'APPLIED' }]],
    [/FROM refund_attempts WHERE id/, [{ id: attemptId }]],
    [/FROM refund_cases c WHERE/, () => [{ id: caseId, status: current, amountFinal: true }]],
  ]);
}

test('an admin resumes a stuck pre-shipment refund with its saved attempt', async (context) => {
  signIn(context, 'admin');
  mockRefundEnvironment(context);
  const pool = stuckRefund();
  const view = await new AdminRefundController({ getPool: () => pool }).resume(request(), caseId);
  assert.equal(view.status, 'REFUNDED');
  assert.equal(pool.queries.some(({ sql }) => /INSERT INTO refund_(cases|attempts|events)/.test(sql)), false);
});

test('only a processing pre-shipment refund can be resumed', async (context) => {
  signIn(context, 'admin');
  mockRefundEnvironment(context);
  const conflict = [409, { status: 'refund_conflict' }];
  for (const refund of [{ status: 'REQUESTED' }, { status: 'REFUNDED' }, { status: 'REVIEW_REQUIRED' },
    { status: 'REJECTED' }, { postShipmentClaimId: randomUUID() }]) {
    const pool = stuckRefund(refund);
    assert.deepEqual(await rejection(() =>
      new AdminRefundController({ getPool: () => pool }).resume(request(), caseId)), conflict);
    assert.equal(pool.queries.some(({ sql }) => /refund_events e JOIN/.test(sql)), false);
  }
  assert.equal((await rejection(() => new AdminRefundController({ getPool: () => fakePool([]) })
    .resume(request(), caseId)))[0], 404);
});

test('refund resume keeps the approval checks for origin, role and mock mode', async (context) => {
  mockRefundEnvironment(context);
  const controller = new AdminRefundController({ getPool: () => stuckRefund() });
  assert.equal((await rejection(() => controller.resume(
    request({ headers: { cookie: 'sm_session=unit', origin: 'http://evil.invalid' } }), caseId)))[0], 403);
  assert.equal((await rejection(() => controller.resume(
    request({ headers: { origin: 'http://127.0.0.1:9091' } }), caseId)))[0], 401);
  signIn(context, 'customer');
  assert.equal((await rejection(() => controller.resume(request(), caseId)))[0], 403);
  signIn(context, 'admin');
  assert.equal((await rejection(() => controller.resume(request(), 'not-an-id')))[0], 400);
  process.env.PAYMENT_MODE = 'live';
  assert.equal((await rejection(() => controller.resume(request(), caseId)))[0], 404);
});

test('the admin refund detail says whether a claim owns the refund', async () => {
  const postShipmentClaimId = randomUUID();
  const pool = stuckRefund({ postShipmentClaimId });
  await getAdminRefundCase(pool, accountId, caseId);
  assert.ok(pool.queries.some(({ sql }) => /post_shipment_claim_id AS "postShipmentClaimId"/.test(sql)));
});

const fulfillmentPool = (status, version, refunds) => fakePool([
  [/FROM refund_cases/, refunds],
  [/FOR UPDATE OF s/, [{ id: shipmentId }]],
  [/FOR UPDATE OF f/, [{ shipmentOrderId: shipmentId, status, version, expectedShipDate: '2027-01-04',
    carrierCode: null, carrierName: null, trackingNumber: null, currentSeoulDate: '2027-01-02' }]],
]);
const ship = { carrierCode: 'hanjin', trackingNumber: 'TRACK1' };

test('a refund in progress is named when it blocks shipping', async (context) => {
  signIn(context, 'seller');
  const seller = (pool, expectedVersion = 1) => rejection(() =>
    new SellerFulfillmentController({ getPool: () => pool }).transition(request(), shipmentId,
      { targetStatus: 'SHIPPED', expectedVersion, ...ship }));
  const blocked = [409, { status: 'fulfillment_conflict', reason: 'Refund in progress' }];
  assert.deepEqual(await seller(fulfillmentPool('PACKING', 1, [{ id: caseId }])), blocked);
  assert.deepEqual(await seller(fulfillmentPool('PACKING', 2, [])), [409, { status: 'fulfillment_conflict' }]);

  signIn(context, 'admin');
  const admin = (pool) => rejection(() =>
    new AdminFulfillmentController({ getPool: () => pool }).correct(request(), shipmentId,
      { expectedVersion: 1, corrected: { status: 'SHIPPED', ...ship },
        reason: '출고 확인', customerMessage: '출고했습니다' }));
  assert.deepEqual(await admin(fulfillmentPool('READY', 1, [{ id: caseId }])), blocked);
  assert.deepEqual(await admin(fulfillmentPool('READY', 2, [])), [409, { status: 'fulfillment_conflict' }]);
});
