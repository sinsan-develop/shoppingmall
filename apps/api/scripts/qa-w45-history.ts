import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { openPaymentFulfillments } from '../src/fulfillment/repository.js';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150045';
const freshEmail = `qa+${runId}-fresh-customer@example.invalid`;
const extraOrders = 42;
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
    const [customer, seller] = fixture.emails;
    const buyer = fixture.accountIds[0];
    const freshId = (await pool.query(`WITH account AS (INSERT INTO accounts DEFAULT VALUES RETURNING id),
      identity AS (INSERT INTO account_identities(account_id,kind,identifier,password_hash,verified_at)
        SELECT account.id,'email',$1,i.password_hash,now() FROM account,account_identities i WHERE i.identifier=$2)
      INSERT INTO account_roles(account_id,role) SELECT id,'customer' FROM account RETURNING account_id AS id`,
    [freshEmail, customer])).rows[0].id;

    // 결제완료 주문 42건: 19~23번째는 주문 시각이 마이크로초까지 같아 첫 쪽 경계(20번째)에 걸친다
    const client = await pool.connect();
    const orders: string[] = [];
    try {
      await client.query('BEGIN');
      for (let index = 0; index < extraOrders; index += 1) {
        const position = index >= 18 && index < 23 ? 18 : index;
        const createdAt = `2026-11-20T03:${String(59 - position).padStart(2, '0')}:00.123456Z`;
        const paidAt = new Date(Date.parse(createdAt) + 60_000);
        const expiresAt = new Date(Date.parse(createdAt) + 3_600_000);
        const fingerprint = randomBytes(32).toString('hex');
        // 첫 주문만 발송 묶음 2개·품목 3개
        const groups = index === 0 ? [[0], [1, 2]] : [[index % 2]];
        const price = 10_000 + index * 100;
        const goods = price * groups.flat().length;
        const payable = goods + 3000 * groups.length;
        const reservationId = (await client.query(`INSERT INTO checkout_reservations
          (account_id,idempotency_key,status,created_at,expires_at,ended_at)
          VALUES ($1,$2,'CONSUMED',$3,$4,$5) RETURNING id`, [buyer, randomUUID(), createdAt, expiresAt, paidAt])).rows[0].id;
        for (const option of groups.flat()) await client.query(
          'INSERT INTO checkout_reservation_lines(reservation_id,option_id,quantity) VALUES ($1,$2,1)',
          [reservationId, fixture.optionIds[option]]);
        const orderId = (await client.query(`INSERT INTO checkout_orders
          (account_id,reservation_id,idempotency_key,request_fingerprint,address_id,recipient_name,phone,
            postal_code,line1,line2,goods_won,goods_discount_won,shipping_fee_won,shipping_support_won,
            payable_won,status,created_at,expires_at,ended_at,paid_at)
          VALUES ($1,$2,$3,$4,$5,'가상고객','01000000000','12345','서울시 가상구 테스트로 1',
            '가상 101호',$6,0,$7,0,$8,'PAID',$9,$10,$11,$11) RETURNING id`,
        [buyer, reservationId, randomUUID(), fingerprint, fixture.addressId, goods, 3000 * groups.length,
          payable, createdAt, expiresAt, paidAt])).rows[0].id;
        orders.push(orderId);
        const shipments: string[] = [];
        for (const [group, options] of groups.entries()) {
          const shipmentId = (await client.query(`INSERT INTO shipment_orders
            (checkout_order_id,shipment_key,shipping_mode,seller_id,goods_won,goods_discount_won,
              shipping_fee_won,shipping_support_won,payable_won,status)
            VALUES ($1,$2,'seller_direct',$3,$4,0,3000,0,$5,'PAID') RETURNING id`,
          [orderId, `seller_direct:${group}`, fixture.sellerIds[options[0]], price * options.length,
            price * options.length + 3000])).rows[0].id;
          shipments.push(shipmentId);
          for (const option of options) await client.query(`INSERT INTO shipment_order_lines
            (shipment_order_id,product_id,option_id,seller_id,product_name,option_name,
              unit_price_won,quantity,goods_discount_won,goods_payable_won)
            VALUES ($1,$2,$3,$4,$5,'기본',$6,1,0,$6)`, [shipmentId, fixture.productIds[option], fixture.optionIds[option],
            fixture.sellerIds[options[0]], `W45 주문상품 ${String(index + 1).padStart(2, '0')}`, price]);
        }
        const attemptId = (await client.query(`INSERT INTO payment_attempts
          (checkout_order_id,provider,provider_order_id,requested_won,idempotency_key,request_fingerprint,
            status,created_at,ended_at) VALUES ($1,'mock',$2,$3,$4,$5,'APPROVED',$6,$6) RETURNING id`,
        [orderId, `qa-w45-${index}`, payable, randomUUID(), fingerprint, paidAt])).rows[0].id;
        const eventId = (await client.query(`INSERT INTO payment_events
          (payment_attempt_id,provider,provider_event_id,outcome,verified_order_id,provider_payment_id,
            amount_won,event_fingerprint,received_at,processing_status,processed_at)
          VALUES ($1,'mock',$2,'APPROVED',$3,$4,$5,$6,$7,'APPLIED',$7) RETURNING id`,
        [attemptId, `qa-w45-event-${index}`, orderId, `qa-w45-payment-${index}`, payable, fingerprint, paidAt])).rows[0].id;
        for (const [group, shipmentId] of shipments.entries()) await client.query(`INSERT INTO shipment_fulfillments
          (shipment_order_id,fulfillment_seller_id,status,cutoff_time) VALUES ($1,$2,'PAYMENT_PENDING','14:00')`,
        [shipmentId, fixture.sellerIds[groups[group][0]]]);
        await openPaymentFulfillments(client, shipments.map((shipmentOrderId) => ({ shipmentOrderId, cutoffTime: '14:00' })),
          eventId, paidAt);
        await client.query(`INSERT INTO order_status_events(checkout_order_id,status,reason,created_at)
          VALUES ($1,'PAID','W45 QA 모의 결제 승인',$2)`, [orderId, paidAt]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }

    const expected = (await pool.query(`SELECT id,payable_won AS won FROM checkout_orders
      WHERE account_id=$1 AND status='PAID' ORDER BY created_at DESC,id DESC`, [buyer])).rows;
    assert.equal(expected.length, extraOrders + 3);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, freshId, expected,
      addressId: fixture.addressId, option: fixture.optionIds[0] }), { mode: 0o600, flag: 'wx' });
    await writeFile('/work/credential.json', JSON.stringify({ customer, seller, fresh: freshEmail, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W45_HISTORY_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const orders = (await pool.query('SELECT status,count(*)::int AS n FROM checkout_orders GROUP BY 1 ORDER BY 1')).rows;
    const refunds = (await pool.query(`SELECT c.status,l.product_name AS product FROM refund_cases c
      JOIN shipment_order_lines l ON l.shipment_order_id=c.shipment_order_id`)).rows;
    console.info(`W45_DB=${JSON.stringify({ orders, refunds })}`);
  } else throw new Error('usage: qa-w45-history.ts seed|verify');
} finally { await pool.end(); }
