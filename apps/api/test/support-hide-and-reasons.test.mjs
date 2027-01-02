import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import * as claimRoutes from '../src/support/claims.controller.ts';
import { createClaim, approveClaim, replyToClaim } from '../src/support/claims.ts';
import { createPurchaseConfirmation } from '../src/support/confirmations.ts';
import * as questionRoutes from '../src/support/questions.controller.ts';
import * as questions from '../src/support/questions.ts';

function fakeDb(answers) {
  const calls = [];
  return { calls, query: async (sql, values = []) => {
    calls.push({ sql, values });
    const found = answers.find(([pattern]) => pattern.test(sql));
    const rows = found ? found[1] : [];
    return { rows, rowCount: rows.length };
  } };
}

test('a seller reply to a decided claim is a conflict that names the reason', async () => {
  const db = fakeDb([[/SELECT c\.status/, [{ status: 'REJECTED' }]]]);
  await assert.rejects(claimRoutes.handle(() => replyToClaim(db, { claimId: randomUUID(),
    sellerId: randomUUID(), actorAccountId: randomUUID(), body: '늦은 답변',
    idempotencyKey: randomUUID() })), (error) => {
    assert.equal(error.getStatus(), 409);
    assert.deepEqual(error.getResponse(),
      { status: 'support_conflict', reason: 'Claim already decided' });
    return true;
  });
});

test('an admin correction to SHIPPED counts as shipping evidence', async () => {
  const shipped = [[/FROM shipment_orders shipment/, [{ id: 'shipment' }]],
    [/FROM shipment_fulfillments/, [{ shipment_order_id: 'shipment', status: 'SHIPPED' }]],
    [/FROM accounts actor/, [{}]], [/FROM checkout_orders/, [{ status: 'PAID' }]],
    [/FROM shipment_orders\s/, [{ status: 'PAID', payableWon: 1 }]],
    [/checkout_order_id AS "orderId"/, [{ orderId: 'order', shipmentId: 'shipment' }]]];
  const ids = { customerAccountId: randomUUID(), orderId: randomUUID(),
    shipmentOrderId: randomUUID(), optionId: randomUUID(), idempotencyKey: randomUUID() };
  for (const [run, answers] of [
    [(db) => createClaim(db, { ...ids, kind: 'CLAIM', reasonCode: 'other', reason: '사유', quantity: 1 }), shipped],
    [(db) => createPurchaseConfirmation(db, ids), []],
    [(db) => approveClaim(db, { claimId: randomUUID(), adminAccountId: randomUUID(), reason: '승인',
      version: 1, idempotencyKey: randomUUID() }, { APP_ENV: 'development', PAYMENT_MODE: 'mock' }), shipped],
  ]) {
    const db = fakeDb(answers);
    await assert.rejects(run(db), /Support unavailable/);
    const evidence = db.calls.find(({ sql }) => /shipment_fulfillment_events/.test(sql)).sql;
    assert.match(evidence, /action IN \('MARK_SHIPPED','ADMIN_CORRECT'\)\s+AND to_status='SHIPPED'/);
  }
});

test('hiding a question records the reason on the public answer and is repeatable', async () => {
  const input = { questionId: randomUUID(), adminAccountId: randomUUID(), reason: ' 개인정보 포함 ' };
  const db = fakeDb([[/FROM support_questions WHERE id=\$1 FOR/, [{ status: 'PUBLISHED' }]],
    [/FROM support_question_messages m/, [{ id: 'message-1' }]]]);
  await questions.hideQuestion(db, input);
  assert.ok(db.calls.some(({ sql }) => /UPDATE support_questions SET status='HIDDEN'/.test(sql)));
  assert.deepEqual(db.calls.find(({ sql }) => /INSERT INTO support_question_message_events/.test(sql)).values,
    ['message-1', input.adminAccountId, '개인정보 포함']);

  const unanswered = fakeDb([[/FROM support_questions WHERE id=\$1 FOR/, [{ status: 'OPEN' }]]]);
  await questions.hideQuestion(unanswered, input);
  assert.equal(unanswered.calls.some(({ sql }) => /INSERT INTO support_question_message_events/.test(sql)), false);
  assert.ok(unanswered.calls.some(({ sql, values }) => /INSERT INTO audit_events/.test(sql) &&
    values.includes(JSON.stringify({ reason: '개인정보 포함' }))), 'an unanswered question keeps its reason too');

  const retry = (reason) => fakeDb([[/FROM support_questions WHERE id=\$1 FOR/, [{ status: 'HIDDEN' }]],
    [/FROM audit_events/, [{ actorId: input.adminAccountId, reason }]]]);
  const same = retry('개인정보 포함');
  await questions.hideQuestion(same, input);
  assert.equal(same.calls.some(({ sql }) => /INSERT|UPDATE support/.test(sql)), false);
  await assert.rejects(questions.hideQuestion(retry('다른 사유'), input), /Support question hidden/);
  await assert.rejects(questions.hideQuestion(fakeDb([]), input), /Support unavailable/);
  for (const reason of ['', '   ', 'x'.repeat(501)])
    await assert.rejects(questions.hideQuestion(db, { ...input, reason }), /Invalid support request/);
});

test('publishing or answering a hidden question is a named conflict, others stay not found', async () => {
  const hidden = () => fakeDb([[/JOIN account_roles/, [{}]],
    [/SELECT status FROM support_questions/, [{ status: 'HIDDEN' }]]]);
  const ids = { questionId: randomUUID(), sellerId: randomUUID(), actorAccountId: randomUUID(),
    messageId: randomUUID(), adminAccountId: randomUUID(), idempotencyKey: randomUUID(), body: '답변' };
  await assert.rejects(questions.publishQuestionMessage(hidden(), ids), /Support question hidden/);
  await assert.rejects(questions.replyToQuestion(hidden(), ids), /Support question hidden/);
  await assert.rejects(questions.publishQuestionMessage(fakeDb([]), ids), /Support unavailable/);
  await assert.rejects(questions.replyToQuestion(fakeDb([]), ids), /Support unavailable/);
  assert.equal(typeof questionRoutes.handle, 'function');
  await assert.rejects(questionRoutes.handle(() => Promise.reject(new Error('Support question hidden'))),
    (error) => {
      assert.equal(error.getStatus(), 409);
      assert.deepEqual(error.getResponse(), { status: 'support_conflict', reason: 'Question hidden' });
      return true;
    });
});

test('seller question list and detail carry the product name', async () => {
  const row = { id: randomUUID(), productId: randomUUID(), productName: '햇사과', body: '문의',
    status: 'OPEN', createdAt: new Date(), cursorTime: '2026-10-07T00:00:00.000000Z' };
  const list = await questions.listSellerQuestions(fakeDb([[/FROM support_questions/, [row]]]),
    randomUUID(), randomUUID(), { limit: 20 });
  assert.equal(list.items[0].productName, '햇사과');
  const db = fakeDb([[/FROM support_questions/, [row]]]);
  assert.equal((await questions.getSellerQuestion(db, randomUUID(), row.id)).productName, '햇사과');
  assert.match(db.calls[0].sql, /AS "productName"/);
  const customer = fakeDb([[/FROM support_questions/, [{ ...row, productName: undefined }]]]);
  await questions.getCustomerQuestion(customer, randomUUID(), row.id);
  assert.doesNotMatch(customer.calls[0].sql, /productName/, 'a draft title must not reach customers');
});
