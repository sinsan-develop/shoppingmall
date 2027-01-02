import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PromotionAdminController } from '../src/promotions/admin.controller.ts';
import { PromotionAdminService } from '../src/promotions/admin-service.ts';

const actor = { accountId: randomUUID(), role: 'admin' };
const campaign = { title: '제철 할인', kind: 'goods_discount', scope: 'all', targetIds: [],
  startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2027-01-01T00:00:00.000Z', minimumEligibleGoodsWon: 0,
  amountKind: 'fixed', amountValue: 3000, maxDiscountWon: null, directIssueLimit: null,
  totalUseLimit: 2, perAccountUseLimit: 1, code: 'HARVEST2026' };
const poolFailingAt = (table, constraint) => ({ connect: async () => ({ release() {}, async query(sql) {
  if (sql.includes(`INSERT INTO ${table}`)) throw Object.assign(new Error('duplicate'), { code: '23505', constraint });
  return { rows: [{ id: randomUUID(), status: 'active', directIssueLimit: 5, count: 0 }]
    .slice(sql.includes('g.idempotency_key') ? 1 : 0) };
} }) });
const refusal = (work) => PromotionAdminController.prototype.handle(work).then(
  () => assert.fail('refusal expected'), (error) => ({ status: error.getStatus(), body: error.getResponse() }));

test('a duplicate public code and a repeated grant are refused with their own reasons', async () => {
  assert.deepEqual(await refusal(() => new PromotionAdminService(
    poolFailingAt('promotion_codes', 'promotion_codes_code_uq')).create(actor, campaign)),
  { status: 409, body: { status: 'promotion_conflict', reason: 'Promotion code exists' } });
  assert.deepEqual(await refusal(() => new PromotionAdminService(
    poolFailingAt('promotion_grants', 'promotion_grants_account_version_source_uq'))
    .issue(actor, randomUUID(), randomUUID(), '단골', randomUUID())),
  { status: 409, body: { status: 'promotion_conflict', reason: 'Promotion already granted' } });
  assert.deepEqual(await refusal(() => new PromotionAdminService(
    poolFailingAt('promotion_grants', 'promotion_grants_actor_key_uq'))
    .issue(actor, randomUUID(), randomUUID(), '단골', randomUUID())),
  { status: 409, body: { status: 'promotion_conflict', reason: 'Promotion conflict' } });
});
