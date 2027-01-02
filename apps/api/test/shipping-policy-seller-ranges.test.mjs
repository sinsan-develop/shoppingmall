import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { ShippingPolicies } from '../src/shipping/service.ts';

test('effective policy keeps merged ranges and lists the seller ranges separately', async () => {
  const sellerId = randomUUID();
  let policy = { feeWon: 2000, freeThresholdWon: 60000, cutoffTime: null,
    blockedPostalRanges: [{ start: '63100', end: '63199' }] };
  const pool = { async query(sql) {
    return { rows: [sql.includes('FROM shipping_policy_global') ? { feeWon: 3000, freeThresholdWon: 50000,
      cutoffTime: null, blockedPostalRanges: [{ start: '63000', end: '63099' }], lockedFee: false,
      lockedThreshold: false, lockedCutoff: false, updatedAt: new Date() } : { id: sellerId, policy, approvedAt: null }] };
  } };
  const own = await new ShippingPolicies(pool).getEffective(sellerId);
  assert.deepEqual(own.policy.blockedPostalRanges, [{ start: '63000', end: '63199' }]);
  assert.deepEqual(own.sellerBlockedPostalRanges, [{ start: '63100', end: '63199' }]);
  policy = null;
  assert.deepEqual((await new ShippingPolicies(pool).getEffective(sellerId)).sellerBlockedPostalRanges, []);
});
