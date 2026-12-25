import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { completeSellerPeriodTransaction } from '../src/settlement/complete.ts';
import { AdminSettlementController } from '../src/settlement/controller.ts';
import { recordManualCommission } from '../src/settlement/commission.ts';
import { parseSettlementQuery } from '../src/settlement/query.ts';
import { readSettlement } from '../src/settlement/repository.ts';

test('a transaction committed between completion insert and link selection stays late', {
  skip: !process.env.S6_SETTLEMENT_TEST_DB_SYSTEM_ID,
}, async () => {
  assert.equal(process.env.PGDATABASE, 'shoppingmall_s6_schema_1008');
  const pool = new Pool();
  let firstClient;
  let competingClient;
  try {
    const identity = (await pool.query(`SELECT system_identifier::text AS id
      FROM pg_control_system()`)).rows[0].id;
    assert.equal(identity, process.env.S6_SETTLEMENT_TEST_DB_SYSTEM_ID);
    const adminId = (await pool.query('INSERT INTO accounts DEFAULT VALUES RETURNING id')).rows[0].id;
    await pool.query(`INSERT INTO account_roles(account_id,role) VALUES ($1,'admin')`, [adminId]);
    const categoryId = (await pool.query(`INSERT INTO seller_categories(name)
      VALUES ($1) RETURNING id`, [`S6 경합 ${randomUUID()}`])).rows[0].id;
    const sellerId = (await pool.query(`INSERT INTO sellers(category_id,display_name)
      VALUES ($1,'경합 농가') RETURNING id`, [categoryId])).rows[0].id;
    firstClient = await pool.connect();
    competingClient = await pool.connect();
    const first = await recordManualCommission(firstClient, adminId, { sellerId,
      requestId: randomUUID(), amountWon: 1000, occurredAt: '2026-05-02T00:00:00.000Z',
      reason: '완료 전 수수료' });
    let late;
    let inserted = false;
    const completionPool = { async connect() {
      return { async query(sql, params) {
        const result = await firstClient.query(sql, params);
        if (typeof sql === 'string' && sql.includes('INSERT INTO seller_settlement_periods') && !inserted) {
          inserted = true;
          late = await recordManualCommission(competingClient, adminId, { sellerId,
            requestId: randomUUID(), amountWon: 1200,
            occurredAt: '2026-05-02T00:00:00.000Z', reason: '완료 중 커밋된 수수료' });
        }
        return result;
      }, release() {} };
    } };
    const completed = await completeSellerPeriodTransaction(completionPool, adminId, {
      sellerId, from: '2026-05-01', to: '2026-05-20', reason: '오프라인 확인',
      expectedEventCount: 1,
    });
    assert.ok(inserted);
    const report = await readSettlement(firstClient, parseSettlementQuery({
      sellerId, from: '2026-05-01', to: '2026-05-20',
    }));
    assert.equal(completed.sellerId, sellerId);
    assert.deepEqual(report.groups[0].items.map(({ id }) => id), [first.id]);
    assert.deepEqual(report.lateGroups[0].items.map(({ id }) => id), [late.id]);
    assert.equal(report.completions[0].frozenTotals.commission, 1000);
  } finally {
    firstClient?.release();
    competingClient?.release();
    await pool.end();
    // Only the dedicated disposable DB/container may retain the committed QA rows.
  }
});

test('two overlapping completions blocking each other answer as an overlap', {
  skip: !process.env.S6_SETTLEMENT_TEST_DB_SYSTEM_ID,
}, async () => {
  assert.equal(process.env.PGDATABASE, 'shoppingmall_s6_schema_1008');
  const pool = new Pool();
  const other = await pool.connect();
  try {
    assert.equal((await pool.query('SELECT system_identifier::text AS id FROM pg_control_system()')).rows[0].id,
      process.env.S6_SETTLEMENT_TEST_DB_SYSTEM_ID);
    const adminId = (await pool.query('INSERT INTO accounts DEFAULT VALUES RETURNING id')).rows[0].id;
    await pool.query("INSERT INTO account_roles(account_id,role) VALUES ($1,'admin')", [adminId]);
    const category = (await pool.query('INSERT INTO seller_categories(name) VALUES ($1) RETURNING id,name',
      [`S6 겹침 ${randomUUID()}`])).rows[0];
    const sellerId = (await pool.query(`INSERT INTO sellers(category_id,display_name)
      VALUES ($1,'겹침 농가') RETURNING id`, [category.id])).rows[0].id;
    const controller = Object.create(AdminSettlementController.prototype);
    controller.context = async () => ({ pool, accountId: adminId });
    const insert = (from, to) => other.query(`INSERT INTO seller_settlement_periods
      (seller_id,seller_category_id_at_completion,seller_category_name_at_completion,start_date,end_date,
       completed_by,reason,completed_at) VALUES ($1,$2,$3,$4,$5,$6,'다른 관리자',now())`,
    [sellerId, category.id, category.name, from, to, adminId]);
    const pid = (await other.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    await other.query('BEGIN');
    // 교착은 완료 요청 쪽에서 드러나게 한다
    await other.query("SET LOCAL deadlock_timeout='30s'");
    await insert('2026-05-01', '2026-05-10');
    const running = controller.complete({ headers: { origin: process.env.WEB_ORIGIN ?? 'http://127.0.0.1:9091' } },
      { sellerId, from: '2026-05-05', to: '2026-05-15', reason: '오프라인 확인', expectedEventCount: 0 });
    running.catch(() => {});
    let blocked = false;
    for (let i = 0; i < 200 && !blocked; i++) {
      blocked = (await pool.query('SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked',
        [pid])).rows[0].blocked;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(blocked, true, 'the completion must wait for the other one');
    await insert('2026-05-12', '2026-05-14');
    await assert.rejects(running, (error) => {
      assert.equal(error.getStatus?.(), 409, error.code);
      assert.deepEqual(error.getResponse(), { status: 'settlement_period_overlap' });
      return true;
    });
  } finally {
    await other.query('ROLLBACK');
    other.release();
    await pool.end();
  }
});
