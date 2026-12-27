import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { getAdminRefundCase, getCustomerRefundCase, getRefundCase, listAdminRefundCases,
  listCustomerRefundCases } from '../src/refunds/service.ts';

const [accountId, orderId, caseId] = [randomUUID(), randomUUID(), randomUUID()];

// 연결을 돌려준 시점에 끝나지 않은 조회와, 돌려준 뒤 시작한 조회를 센다
function trackedPool({ rows = 1, failAt } = {}) {
  const seen = { queries: 0, active: 0, releases: 0, activeAtRelease: 0, afterRelease: 0 };
  const client = {
    async query() {
      const number = seen.queries += 1;
      if (seen.releases) seen.afterRelease += 1;
      seen.active += 1;
      await new Promise((resolve) => { setImmediate(resolve); });
      seen.active -= 1;
      if (number === failAt) throw new Error('query failed');
      return { rowCount: rows, rows: Array.from({ length: rows }, () => ({ id: caseId, amountFinal: true })) };
    },
    release() { seen.releases += 1; seen.activeAtRelease = seen.active; },
  };
  return { seen, pool: { connect: async () => client } };
}
const settled = async () => {
  for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => { setImmediate(resolve); });
};
const assertReleasedLast = (seen) => assert.deepEqual(
  [seen.releases, seen.activeAtRelease, seen.afterRelease], [1, 0, 0]);

const reads = {
  getRefundCase: (pool) => getRefundCase(pool, accountId, 'customer', caseId),
  listCustomerRefundCases: (pool) => listCustomerRefundCases(pool, accountId, orderId),
  getCustomerRefundCase: (pool) => getCustomerRefundCase(pool, accountId, orderId, caseId),
  listAdminRefundCases: (pool) => listAdminRefundCases(pool, accountId, {}),
  getAdminRefundCase: (pool) => getAdminRefundCase(pool, accountId, caseId),
};

for (const [name, read] of Object.entries(reads)) {
  test(`${name} returns its connection only after every query ends`, async () => {
    const { pool, seen } = trackedPool({ rows: 2 });
    assert.ok(await read(pool));
    await settled();
    assertReleasedLast(seen);
  });
}

test('a failed read in the customer refund list leaves no query on the returned connection', async () => {
  // 1 권한, 2 목록, 3 첫 환불 상세
  const { pool, seen } = trackedPool({ rows: 2, failAt: 3 });
  await assert.rejects(listCustomerRefundCases(pool, accountId, orderId), /query failed/);
  await settled();
  assertReleasedLast(seen);
});
