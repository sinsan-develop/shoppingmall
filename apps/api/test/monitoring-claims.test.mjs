import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMonitoringQuery } from '../src/monitoring/query.ts';
import { readMonitoring } from '../src/monitoring/repository.ts';

async function claimListQuery(claimStatus) {
  const calls = [];
  const client = { release() {}, query: async (sql, values = []) => {
    calls.push({ sql, values });
    if (/transaction_timestamp/.test(sql)) return { rows: [{ now: new Date() }] };
    if (/AS published/.test(sql)) return { rows: [{ published: '0', sold_out: '0' }] };
    return { rows: [] };
  } };
  const filter = parseMonitoringQuery({ from: '2026-10-06', to: '2026-10-06', claimStatus });
  await readMonitoring({ connect: async () => client }, filter);
  return { filter, ...calls.find(({ sql }) => /ORDER BY claim\.created_at/.test(sql)) };
}

test('without a status every open claim is listed, whatever the period', async () => {
  const { filter, sql, values } = await claimListQuery('');
  assert.match(sql, /OR \(\$4::text IS NULL AND claim\.status IN \(/);
  assert.deepEqual(values, [filter.start, filter.endExclusive, null, null]);
});

test('a chosen claim status replaces the to-do filter, within the period, so finished claims can be listed', async () => {
  const { sql, values } = await claimListQuery('REFUNDED');
  assert.equal(values[3], 'REFUNDED');
  assert.match(sql, /claim\.status=\$4 AND claim\.created_at >= \$1 AND claim\.created_at < \$2\)/);
});
