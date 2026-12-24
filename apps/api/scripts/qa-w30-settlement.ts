import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { recordPaidSettlement } from '../src/settlement/record.js';
import { runSupportUiFixture } from './qa-support-ui-fixture.js';

const runId = 'a0150030';
const databaseUrl = process.env.DATABASE_URL!;
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, `shoppingmall_s52_support_ui_${runId}`);
  assert.equal(target.id, process.env.S52_SUPPORT_UI_DB_SYSTEM_ID);
  assert.notEqual(target.id, '7622490131194466339');
  if (process.argv[2] === 'seed') {
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 28);
    const password = randomBytes(24).toString('hex');
    const fixture = await runSupportUiFixture('seed', runId, databaseUrl, password, undefined, target.id);
    assert.ok('orderId' in fixture);
    // 모의 결제 주문의 정산 사건은 제품의 결제 기록 함수로 만든다.
    const client = await pool.connect();
    let emptySeller;
    try {
      await client.query('BEGIN');
      const event = (await client.query('SELECT processed_at AS at,amount_won AS won FROM payment_events WHERE id=$1',
        [fixture.paymentEventId])).rows[0];
      await recordPaidSettlement(client, { orderId: fixture.orderId, eventId: fixture.paymentEventId,
        paidAt: event.at, payableWon: Number(event.won) });
      const category = (await client.query(
        "INSERT INTO seller_categories(name) VALUES ('W30 거래 없는 분류') RETURNING id")).rows[0].id;
      emptySeller = (await client.query(
        "INSERT INTO sellers(category_id,display_name) VALUES ($1,'W30 거래 없는 판매자') RETURNING id",
        [category])).rows[0].id;
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, orderId: fixture.orderId,
      shipmentId: fixture.shipmentId, optionId: fixture.optionId, farm: fixture.sellerIds[0],
      owool: fixture.sellerIds[1], emptySeller }), { mode: 0o600, flag: 'wx' });
    const [customer, , seller, , admin] = fixture.emails;
    await writeFile('/work/credential.json', JSON.stringify({ customer, seller, admin, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W30_SETTLEMENT_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const events = (await pool.query(`SELECT e.kind,e.amount_won::int AS won,e.reason,
      e.correction_direction AS direction,s.display_name AS seller,
      to_char(e.occurred_at AT TIME ZONE 'Asia/Seoul','YYYY-MM-DD HH24:MI') AS seoul,
      EXISTS(SELECT 1 FROM seller_settlement_period_event_links l WHERE l.event_id=e.id) AS linked
      FROM settlement_events e JOIN sellers s ON s.id=e.seller_id ORDER BY e.recorded_at,e.id`)).rows;
    const periods = (await pool.query(`SELECT s.display_name AS seller,p.start_date::text AS start,
      p.end_date::text AS end,p.reason,(SELECT count(*)::int FROM seller_settlement_period_event_links l
      WHERE l.period_id=p.id) AS events FROM seller_settlement_periods p
      JOIN sellers s ON s.id=p.seller_id ORDER BY p.completed_at`)).rows;
    console.info(`W30_DB=${JSON.stringify({ events, periods }, null, 1)}`);
  } else throw new Error('usage: qa-w30-settlement.ts seed|verify');
} finally { await pool.end(); }
