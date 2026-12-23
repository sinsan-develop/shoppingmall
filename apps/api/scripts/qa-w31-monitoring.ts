import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { runFulfillmentUiFixture } from './qa-fulfillment-ui-fixture.js';

const runId = 'a0150031';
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
    // 사진 검사가 필요한 상품 승인 요청과 50건 초과 문의만 DB에 직접 만든다.
    const proposal = (await pool.query(`WITH product AS (
        INSERT INTO products(seller_id,category_id) VALUES ($1,$2) RETURNING id)
      INSERT INTO product_revisions(product_id,version,title,description,origin_label,shipping_mode,status,proposed_by_account_id)
      SELECT id,1,'W31 승인 대기 상품','시험 상품','가상 산지','seller_direct','pending',$3 FROM product RETURNING id`,
    [fixture.sellerIds[0], fixture.productCategoryIds[1], fixture.accountIds[1]])).rows[0].id;
    await pool.query(`INSERT INTO support_questions
      (product_id,customer_account_id,seller_id,body,idempotency_key,created_at)
      SELECT $1,$2,$3,'W31 오래된 문의 ' || n,gen_random_uuid(),'2026-09-01T00:00:00Z'::timestamptz + n * interval '1 minute'
      FROM generate_series(1,50) n`, [fixture.productIds[1], fixture.accountIds[0], fixture.sellerIds[1]]);
    await writeFile('/work/manifest.json', JSON.stringify({ systemId: target.id, proposal,
      sellerIds: fixture.sellerIds, productIds: fixture.productIds, optionIds: fixture.optionIds,
      orderIds: fixture.orderIds, shipmentIds: fixture.shipmentIds, addressId: fixture.addressId }),
    { mode: 0o600, flag: 'wx' });
    const [customer, sellerA, sellerB, owool, admin] = fixture.emails;
    await writeFile('/work/credential.json', JSON.stringify({ customer, sellerA, sellerB, owool, admin, password }),
      { mode: 0o600, flag: 'wx' });
    console.info('W31_MONITORING_SEEDED');
  } else if (process.argv[2] === 'verify') {
    const row = (await pool.query(`SELECT
      (SELECT json_agg(json_build_object('status',status,'won',requested_won) ORDER BY created_at)
        FROM payment_attempts WHERE created_at>='2026-12-01') AS attempts,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM shipment_fulfillments GROUP BY 1) x) AS shipments,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM support_questions GROUP BY 1) x) AS questions,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM support_claims GROUP BY 1) x) AS claims,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM stock_change_requests GROUP BY 1) x) AS stock,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM product_sale_stop_requests GROUP BY 1) x) AS stops,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM seller_shipping_policy_requests GROUP BY 1) x) AS shipping,
      (SELECT json_object_agg(status,n) FROM (SELECT status,count(*) n FROM product_revisions GROUP BY 1) x) AS revisions,
      (SELECT count(*)::int FROM inventory_levels WHERE sellable_quantity=0) AS sold_out`)).rows[0];
    console.info(`W31_DB=${JSON.stringify(row)}`);
  } else throw new Error('usage: qa-w31-monitoring.ts seed|verify');
} finally { await pool.end(); }
