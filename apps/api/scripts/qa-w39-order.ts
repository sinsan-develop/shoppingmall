import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { quoteReservation } from '../src/checkout/reservation-quote.js';
import { CheckoutReservations } from '../src/checkout/reservation-service.js';
import { expirePendingOrders } from '../src/orders/expiry.js';
import { submitPendingOrder } from '../src/orders/service.js';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150039';
const freshEmail = `qa+${runId}-fresh-customer@example.invalid`;
const databaseUrl = process.env.DATABASE_URL!;
const pool = new Pool({ connectionString: databaseUrl, max: 4 });
try {
  const target = (await pool.query(
    'SELECT current_database() AS name,system_identifier::text AS id FROM pg_control_system()')).rows[0];
  assert.equal(target.name, `shoppingmall_s5_fulfillment_ui_${runId}`);
  assert.equal(target.id, process.env.S5_FULFILLMENT_UI_DB_SYSTEM_ID);
  assert.notEqual(target.id, '7622490131194466339');
  if (process.argv[2] === 'seed') {
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations')).rows[0].n, 28);
    const password = randomBytes(24).toString('hex');
    const fixture = await runFulfillmentUiFixture('seed', runId, databaseUrl, password, undefined, target.id);
    assert.ok(fixture && 'orderIds' in fixture);
    const [customer, sellerA, sellerB, owool, admin] = fixture.emails;
    const buyer = fixture.accountIds[0];
    await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account`, [freshEmail, customer]);

    // 실제 예약·주문 경로로 만든다: 하나는 기한 만료, 하나는 발송 묶음이 둘인 결제대기
    const reservations = new CheckoutReservations(pool);
    const submit = async (items: [string, number][]) => {
      await pool.query('DELETE FROM customer_cart_items WHERE account_id=$1', [buyer]);
      for (const [optionId, quantity] of items) await pool.query(
        'INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,$3)', [buyer, optionId, quantity]);
      const reservationId = (await reservations.start(buyer, randomUUID())).id;
      const quote = await quoteReservation(pool, buyer, reservationId);
      const order = await submitPendingOrder(pool, buyer, { reservationId, addressId: fixture.addressId,
        selections: {}, expectedPayableWon: quote.totalWon, idempotencyKey: randomUUID() });
      return { orderId: order.id, reservationId };
    };
    const expired = await submit([[fixture.optionIds[1], 1]]);
    for (const [table, id] of [['checkout_orders', expired.orderId], ['checkout_reservations', expired.reservationId]])
      await pool.query(`UPDATE ${table} SET created_at=clock_timestamp()-interval '16 minutes',
        expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`, [id]);
    assert.equal(await expirePendingOrders(pool, 10), 1);
    const pending = await submit([[fixture.optionIds[0], 2], [fixture.optionIds[2], 1]]);

    const [ready, delayed, shipped] = fixture.orderIds;
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, optionA: fixture.optionIds[0],
      orders: { ready, delayed, shipped, expired: expired.orderId, pending: pending.orderId } }),
    { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, sellerA, sellerB, owool, admin,
      fresh: freshEmail, password }), { mode: 0o600, flag: 'wx' });
    console.info('W39_ORDER_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const rows = (await pool.query(`SELECT o.id AS "orderId",o.status AS "orderStatus",o.payable_won AS "payableWon",
        s.shipment_key AS key,f.status,f.expected_ship_date::text AS "expectedShipDate",f.carrier_code AS "carrierCode",
        f.carrier_name AS "carrierName",f.tracking_number AS "trackingNumber",
        (SELECT count(*)::int FROM shipment_fulfillment_events e WHERE e.shipment_order_id=s.id) AS events
      FROM checkout_orders o JOIN shipment_orders s ON s.checkout_order_id=o.id
      LEFT JOIN shipment_fulfillments f ON f.shipment_order_id=s.id ORDER BY o.created_at,s.shipment_key`)).rows;
    console.info(`W39_DB=${JSON.stringify(rows, null, 1)}`);
  } else throw new Error('usage: qa-w39-order.ts seed|verify');
} finally { await pool.end(); }
