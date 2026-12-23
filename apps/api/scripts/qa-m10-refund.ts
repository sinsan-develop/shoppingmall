import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { openPaymentFulfillments } from '../src/fulfillment/repository.js';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150110';
const databaseUrl = process.env.DATABASE_URL!;
const pool = new Pool({ connectionString: databaseUrl, max: 1 });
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
    const [customer, , , , admin] = fixture.emails;
    const buyer = fixture.accountIds[0];
    // 발송 2건짜리 결제완료 주문: 첫 발송은 한 품목 3개, 둘째 발송은 두 품목(2개+1개)
    const groups = [{ seller: 0, lines: [{ option: 0, name: 'M10 A', price: 10_000, quantity: 3 }] },
      { seller: 1, lines: [{ option: 1, name: 'M10 B', price: 7000, quantity: 2 },
        { option: 2, name: 'M10 C', price: 5000, quantity: 1 }] }];
    const total = (lines: { price: number; quantity: number }[]) =>
      lines.reduce((sum, { price, quantity }) => sum + price * quantity, 0);
    const goods = groups.reduce((sum, { lines }) => sum + total(lines), 0);
    const fingerprint = randomBytes(32).toString('hex');
    const createdAt = new Date(Date.now() - 120_000);
    const paidAt = new Date(Date.now() - 60_000);
    const expiresAt = new Date(Date.now() + 3_600_000);
    const client = await pool.connect();
    let orderId = '';
    const shipmentIds: string[] = [];
    try {
      await client.query('BEGIN');
      const reservationId = (await client.query(`INSERT INTO checkout_reservations
        (account_id,idempotency_key,status,created_at,expires_at,ended_at)
        VALUES ($1,$2,'CONSUMED',$3,$4,$5) RETURNING id`, [buyer, randomUUID(), createdAt, expiresAt, paidAt])).rows[0].id;
      for (const { lines } of groups) for (const { option, quantity } of lines) await client.query(
        'INSERT INTO checkout_reservation_lines(reservation_id,option_id,quantity) VALUES ($1,$2,$3)',
        [reservationId, fixture.optionIds[option], quantity]);
      orderId = (await client.query(`INSERT INTO checkout_orders
        (account_id,reservation_id,idempotency_key,request_fingerprint,address_id,recipient_name,phone,
          postal_code,line1,line2,goods_won,goods_discount_won,shipping_fee_won,shipping_support_won,
          payable_won,status,created_at,expires_at,ended_at,paid_at)
        VALUES ($1,$2,$3,$4,$5,'가상고객','01000000000','12345','서울시 가상구 테스트로 1',
          '가상 101호',$6,0,6000,0,$7,'PAID',$8,$9,$10,$10) RETURNING id`,
      [buyer, reservationId, randomUUID(), fingerprint, fixture.addressId, goods, goods + 6000,
        createdAt, expiresAt, paidAt])).rows[0].id;
      for (const [index, { seller, lines }] of groups.entries()) {
        const shipmentId = (await client.query(`INSERT INTO shipment_orders
          (checkout_order_id,shipment_key,shipping_mode,seller_id,goods_won,goods_discount_won,
            shipping_fee_won,shipping_support_won,payable_won,status)
          VALUES ($1,$2,'seller_direct',$3,$4,0,3000,0,$5,'PAID') RETURNING id`,
        [orderId, `seller_direct:${index}`, fixture.sellerIds[seller], total(lines), total(lines) + 3000])).rows[0].id;
        shipmentIds.push(shipmentId);
        for (const { option, name, price, quantity } of lines) await client.query(`INSERT INTO shipment_order_lines
          (shipment_order_id,product_id,option_id,seller_id,product_name,option_name,
            unit_price_won,quantity,goods_discount_won,goods_payable_won)
          VALUES ($1,$2,$3,$4,$5,'기본',$6,$7,0,$8)`, [shipmentId, fixture.productIds[option], fixture.optionIds[option],
          fixture.sellerIds[seller], name, price, quantity, price * quantity]);
      }
      const attemptId = (await client.query(`INSERT INTO payment_attempts
        (checkout_order_id,provider,provider_order_id,requested_won,idempotency_key,request_fingerprint,
          status,created_at,ended_at) VALUES ($1,'mock','qa-m10',$2,$3,$4,'APPROVED',$5,$5) RETURNING id`,
      [orderId, goods + 6000, randomUUID(), fingerprint, paidAt])).rows[0].id;
      const eventId = (await client.query(`INSERT INTO payment_events
        (payment_attempt_id,provider,provider_event_id,outcome,verified_order_id,provider_payment_id,
          amount_won,event_fingerprint,received_at,processing_status,processed_at)
        VALUES ($1,'mock','qa-m10-event','APPROVED',$2,'qa-m10-payment',$3,$4,$5,'APPLIED',$5) RETURNING id`,
      [attemptId, orderId, goods + 6000, fingerprint, paidAt])).rows[0].id;
      for (const [index, shipmentId] of shipmentIds.entries()) await client.query(`INSERT INTO shipment_fulfillments
        (shipment_order_id,fulfillment_seller_id,status,cutoff_time) VALUES ($1,$2,'PAYMENT_PENDING','14:00')`,
      [shipmentId, fixture.sellerIds[groups[index].seller]]);
      await openPaymentFulfillments(client, shipmentIds.map((shipmentOrderId) => ({ shipmentOrderId, cutoffTime: '14:00' })),
        eventId, paidAt);
      await client.query(`INSERT INTO order_status_events(checkout_order_id,status,reason,created_at)
        VALUES ($1,'PAID','M10 QA 모의 결제 승인',$2)`, [orderId, paidAt]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    const [ready, delayed, shipped] = fixture.orderIds;
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, orderId, shipmentIds,
      options: fixture.optionIds, ready, delayed, shipped, fixtureShipments: fixture.shipmentIds }), { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, admin, password }), { mode: 0o600, flag: 'wx' });
    console.info('M10_REFUND_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const cases = (await pool.query(`SELECT c.status,c.reason_code AS code,c.reason,
      (SELECT json_agg(json_build_object('product',o.product_name,'quantity',l.quantity) ORDER BY o.product_name)
        FROM refund_case_lines l JOIN shipment_order_lines o
          ON o.shipment_order_id=c.shipment_order_id AND o.option_id=l.option_id WHERE l.refund_case_id=c.id) AS lines,
      (SELECT json_agg(e.to_status ORDER BY e.created_at,e.id) FROM refund_case_events e WHERE e.refund_case_id=c.id) AS events
      FROM refund_cases c ORDER BY c.requested_at`)).rows;
    console.info(`M10_DB=${JSON.stringify(cases, null, 1)}`);
  } else throw new Error('usage: qa-m10-refund.ts seed|verify');
} finally { await pool.end(); }
