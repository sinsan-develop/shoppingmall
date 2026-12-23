import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { createApp } from '../src/app.ts';
import { qaNames } from '../scripts/qa-fixture.ts';
import { runQaPublicFixture } from '../scripts/qa-public-fixture.ts';

const origin = 'http://127.0.0.1:9091';
const password = 'test-only-password-12345';

test('customer lists own coupon, previews direct/code discounts and shipping without using a coupon', {
  skip: !process.env.DATABASE_URL,
}, async () => {
  const runId = randomBytes(4).toString('hex');
  const names = qaNames(runId);
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  let seeded = false; let app; let customerId; let optionId; let secondaryProductId;
  const campaignIds = [];
  try {
    const product = await runQaPublicFixture('seed', runId, process.env.DATABASE_URL, password);
    seeded = true;
    optionId = (await pool.query('SELECT id FROM product_options WHERE revision_id=$1',
      [product.revisionId])).rows[0].id;
    const ids = (await pool.query('SELECT identifier,account_id FROM account_identities WHERE identifier=ANY($1::text[])',
      [names.emails])).rows;
    customerId = ids.find((row) => row.identifier === names.emails[0]).account_id;
    const sellerAccountId = ids.find((row) => row.identifier === names.emails[1]).account_id;
    const adminId = ids.find((row) => row.identifier === names.emails[4]).account_id;
    await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,2)',
      [customerId, optionId]);
    const startAt = new Date(Date.now() - 60_000);
    const endAt = new Date(Date.now() + 3_600_000);
    async function campaign(kind, amount, code) {
      const campaignId = (await pool.query(`INSERT INTO promotion_campaigns
        (title,kind,direct_issue_limit,total_use_limit,per_account_use_limit,created_by_account_id)
        VALUES ($1,$2,3,10,2,$3) RETURNING id`, [`QA-${runId}-${kind}`, kind, adminId])).rows[0].id;
      campaignIds.push(campaignId);
      const versionId = (await pool.query(`INSERT INTO promotion_versions
        (campaign_id,version,scope,starts_at,ends_at,minimum_eligible_goods_won,
          amount_kind,amount_value,created_by_account_id)
        VALUES ($1,1,'all',$2,$3,0,'fixed',$4,$5) RETURNING id`,
      [campaignId, startAt, endAt, amount, adminId])).rows[0].id;
      await pool.query('INSERT INTO promotion_codes(version_id,code) VALUES ($1,$2)', [versionId, code]);
      return { campaignId, versionId };
    }
    const goodsCode = `G${runId.toUpperCase()}`;
    const shippingCode = `S${runId.toUpperCase()}`;
    const goods = await campaign('goods_discount', 5000, goodsCode);
    const shipping = await campaign('shipping_support', 3000, shippingCode);
    const grantId = (await pool.query(`INSERT INTO promotion_grants
      (account_id,version_id,source,issued_by_account_id,idempotency_key,reason)
      VALUES ($1,$2,'direct',$3,$4,'QA') RETURNING id`,
    [customerId, goods.versionId, adminId, randomUUID()])).rows[0].id;
    const foreignGrantId = (await pool.query(`INSERT INTO promotion_grants
      (account_id,version_id,source,issued_by_account_id,idempotency_key,reason)
      VALUES ($1,$2,'direct',$3,$4,'QA ownership') RETURNING id`,
    [sellerAccountId, goods.versionId, adminId, randomUUID()])).rows[0].id;

    app = await createApp();
    await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${app.getHttpServer().address().port}`;
    async function cookieFor(email, role) {
      const response = await fetch(`${base}/auth/login`, { method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, role }) });
      assert.equal(response.status, 201);
      return response.headers.get('set-cookie')?.split(';')[0];
    }
    const customer = await cookieFor(names.emails[0], 'customer');
    const seller = await cookieFor(names.emails[1], 'seller');
    const couponsPath = `${base}/customer/promotions/coupons`;
    assert.equal((await fetch(couponsPath)).status, 401);
    assert.equal((await fetch(couponsPath, { headers: { cookie: seller } })).status, 403);
    const available = await fetch(couponsPath, { headers: { cookie: customer } });
    assert.equal(available.status, 200);
    assert.deepEqual((await available.json()).map((item) => item.grantId), [grantId]);

    async function reserve() {
      const response = await fetch(`${base}/customer/checkout/reservations`, { method: 'POST',
        headers: { cookie: customer, origin, 'idempotency-key': randomUUID() } });
      assert.equal(response.status, 201);
      return response.json();
    }
    const hold = await reserve();
    assert.match(hold.id, /^[0-9a-f]{8}-[0-9a-f-]{27}$/i);
    assert.equal(hold.quote.goodsWon, 46000);
    assert.equal(hold.quote.shippingWon, 3000);
    const shipmentKey = hold.quote.shipments[0].key;
    const quotePath = `${base}/customer/checkout/reservations/${hold.id}/promotions/quote`;
    const postQuote = (body, cookie = customer, requestOrigin = origin) => fetch(quotePath, { method: 'POST',
      headers: { cookie, origin: requestOrigin, 'content-type': 'application/json' },
      body: JSON.stringify(body) });
    assert.equal((await postQuote({}, seller)).status, 403);
    assert.equal((await postQuote({}, customer, 'http://invalid.test')).status, 403);
    const emptyQuote = await postQuote({});
    assert.equal(emptyQuote.status, 201, await emptyQuote.clone().text());
    const selection = { goodsCoupon: { grantId }, shippingCoupons: [{ shipmentKey, code: shippingCode }] };
    const direct = await postQuote(selection);
    assert.equal(direct.status, 201, await direct.clone().text());
    const first = await direct.json();
    assert.equal(first.discountWon, 5000);
    assert.equal(first.supportWon, 3000);
    assert.equal(first.payableTotalWon, 41000);
    const code = await postQuote({ goodsCoupon: { code: ` ${goodsCode.toLowerCase()} ` },
      shippingCoupons: [{ shipmentKey, code: shippingCode }] });
    assert.equal(code.status, 201);
    assert.equal((await code.json()).payableTotalWon, first.payableTotalWon);
    assert.equal((await postQuote({ goodsCoupon: { grantId: foreignGrantId } })).status, 404);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM promotion_uses')).rows[0].n, 0);

    const released = await fetch(`${base}/customer/checkout/reservations/${hold.id}`, { method: 'DELETE',
      headers: { cookie: customer, origin } });
    assert.equal(released.status, 200);
    await pool.query('UPDATE customer_cart_items SET quantity=3 WHERE account_id=$1 AND option_id=$2',
      [customerId, optionId]);
    const freeHold = await reserve();
    const free = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}/promotions/quote`, {
      method: 'POST', headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ shippingCoupons: [{ shipmentKey: freeHold.quote.shipments[0].key,
        code: shippingCode }] }),
    });
    assert.equal(free.status, 201);
    const freeQuote = await free.json();
    assert.equal(freeQuote.shippingWon, 0);
    assert.equal(freeQuote.supportWon, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM promotion_uses')).rows[0].n, 0);
    await pool.query(`UPDATE promotion_campaigns SET status='stopped',stopped_by_account_id=$2,
      stopped_at=now(),stop_reason='QA stop' WHERE id=$1`, [shipping.campaignId, adminId]);
    const stopped = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}/promotions/quote`, {
      method: 'POST', headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ shippingCoupons: [{ shipmentKey: freeHold.quote.shipments[0].key,
        code: shippingCode }] }),
    });
    assert.equal(stopped.status, 409);
    const [{ key: freeShipment }] = freeHold.quote.shipments;
    assert.deepEqual(await stopped.json(), { status: 'promotion_quote_conflict', reason: 'stopped',
      shipmentKey: freeShipment });
    await pool.query('UPDATE promotion_versions SET starts_at=$2,ends_at=$3 WHERE id=$1',
      [goods.versionId, new Date(Date.now() + 3_600_000), new Date(Date.now() + 7_200_000)]);
    assert.deepEqual(await (await fetch(couponsPath, { headers: { cookie: customer } })).json(), []);
    const future = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}/promotions/quote`, {
      method: 'POST', headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ goodsCoupon: { grantId } }),
    });
    assert.equal(future.status, 409);
    assert.deepEqual(await future.json(), { status: 'promotion_quote_conflict', reason: 'not_started', shipmentKey: null });
    await pool.query('UPDATE promotion_versions SET starts_at=$2,ends_at=$3 WHERE id=$1',
      [goods.versionId, new Date(Date.now() - 7_200_000), new Date(Date.now() - 3_600_000)]);
    assert.deepEqual(await (await fetch(couponsPath, { headers: { cookie: customer } })).json(), []);
    const goodsReason = async () => {
      const response = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}/promotions/quote`, {
        method: 'POST', headers: { cookie: customer, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ goodsCoupon: { grantId } }) });
      assert.equal(response.status, 409);
      const { status, shipmentKey, ...rest } = await response.json();
      assert.deepEqual([status, shipmentKey], ['promotion_quote_conflict', null]);
      return rest;
    };
    assert.deepEqual(await goodsReason(), { reason: 'ended' });
    await pool.query('UPDATE promotion_versions SET starts_at=$2,ends_at=$3 WHERE id=$1',
      [goods.versionId, startAt, endAt]);
    await pool.query('UPDATE promotion_versions SET minimum_eligible_goods_won=69001 WHERE id=$1', [goods.versionId]);
    assert.deepEqual(await goodsReason(), { reason: 'minimum', minimumWon: 69001 });
    await pool.query("UPDATE promotion_versions SET minimum_eligible_goods_won=0,scope='options',target_ids=$2 WHERE id=$1",
      [goods.versionId, [randomUUID()]]);
    assert.deepEqual(await goodsReason(), { reason: 'not_eligible' });
    await pool.query("UPDATE promotion_versions SET scope='all',target_ids='{}' WHERE id=$1", [goods.versionId]);
    await pool.query('UPDATE promotion_campaigns SET total_use_limit=1 WHERE id=$1', [goods.campaignId]);
    await pool.query(`INSERT INTO promotion_uses
      (account_id,campaign_id,version_id,grant_id,reservation_id,status,idempotency_key,expires_at)
      VALUES ($1,$2,$3,$4,$5,'HELD',$6,$7)`,
    [customerId, goods.campaignId, goods.versionId, grantId, freeHold.id, randomUUID(), endAt]);
    assert.deepEqual(await (await fetch(couponsPath, { headers: { cookie: customer } })).json(), []);
    const exhausted = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}/promotions/quote`, {
      method: 'POST', headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ goodsCoupon: { grantId } }),
    });
    assert.equal(exhausted.status, 409);
    assert.equal((await exhausted.json()).reason, 'sold_out');
    await pool.query('UPDATE promotion_campaigns SET total_use_limit=10,per_account_use_limit=1 WHERE id=$1', [goods.campaignId]);
    assert.deepEqual(await goodsReason(), { reason: 'used' });
    await pool.query('UPDATE promotion_campaigns SET total_use_limit=1,per_account_use_limit=2 WHERE id=$1', [goods.campaignId]);
    await pool.query('DELETE FROM promotion_uses WHERE campaign_id=$1', [goods.campaignId]);
    const releasedFree = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}`, {
      method: 'DELETE', headers: { cookie: customer, origin },
    });
    assert.equal(releasedFree.status, 200);
    const stale = await fetch(`${base}/customer/checkout/reservations/${freeHold.id}/promotions/quote`, {
      method: 'POST', headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ goodsCoupon: { grantId } }),
    });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).reason, 'reservation');
    const categoryId = (await pool.query('SELECT category_id FROM products WHERE id=$1',
      [product.productId])).rows[0].category_id;
    const sellerBId = (await pool.query('SELECT id FROM sellers WHERE display_name=$1',
      [names.sellerB])).rows[0].id;
    secondaryProductId = (await pool.query('INSERT INTO products(seller_id,category_id) VALUES ($1,$2) RETURNING id',
      [sellerBId, categoryId])).rows[0].id;
    const secondaryRevisionId = (await pool.query(`INSERT INTO product_revisions
      (product_id,version,title,description,origin_label,shipping_mode,status,proposed_by_account_id,
        reviewed_by_account_id,reviewed_at)
      VALUES ($1,1,$2,'QA seller B','경남','seller_direct','approved',$3,$4,now()) RETURNING id`,
    [secondaryProductId, `qa-${runId}-seller-b-product`, sellerAccountId, adminId])).rows[0].id;
    const secondaryOptionId = (await pool.query(`INSERT INTO product_options
      (revision_id,name,price_won,display_order) VALUES ($1,'500g',23000,0) RETURNING id`,
    [secondaryRevisionId])).rows[0].id;
    await pool.query('INSERT INTO inventory_levels(option_id,on_hand_quantity,sellable_quantity) VALUES ($1,5,5)',
      [secondaryOptionId]);
    await pool.query('INSERT INTO product_publications(product_id,revision_id,published_by_account_id) VALUES ($1,$2,$3)',
      [secondaryProductId, secondaryRevisionId, adminId]);
    await pool.query('UPDATE customer_cart_items SET quantity=1 WHERE account_id=$1 AND option_id=$2',
      [customerId, optionId]);
    await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
      [customerId, secondaryOptionId]);
    const two = await reserve();
    assert.equal(two.quote.shipments.length, 2);
    const bothCode = `T${runId.toUpperCase()}`;
    const both = await campaign('shipping_support', 3000, bothCode);
    const bothSelection = { shippingCoupons: two.quote.shipments.map((part) =>
      ({ shipmentKey: part.key, code: bothCode })) };
    const bothPath = `${base}/customer/checkout/reservations/${two.id}/promotions/quote`;
    const bothQuote = await fetch(bothPath, { method: 'POST',
      headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify(bothSelection) });
    assert.equal(bothQuote.status, 201, await bothQuote.clone().text());
    assert.equal((await bothQuote.json()).supportWon, 6000);
    await pool.query('UPDATE promotion_campaigns SET total_use_limit=1 WHERE id=$1', [both.campaignId]);
    const overLimit = await fetch(bothPath, { method: 'POST',
      headers: { cookie: customer, origin, 'content-type': 'application/json' },
      body: JSON.stringify(bothSelection) });
    assert.equal(overLimit.status, 409);
    assert.equal((await overLimit.json()).reason, 'sold_out');

    // 틀린 코드는 고객마다 15분에 10번까지만 받고, 동시에 보내도 넘지 못한다
    const quoteTwo = (body) => fetch(bothPath, { method: 'POST',
      headers: { cookie: customer, origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const wrong = await Promise.all(Array.from({ length: 14 }, (_, index) =>
      quoteTwo({ goodsCoupon: { code: `NOPE${index}` } })));
    assert.deepEqual(wrong.map((response) => response.status).sort(), [...Array(10).fill(404), ...Array(4).fill(429)]);
    assert.deepEqual(await wrong.find((response) => response.status === 429).json(), { status: 'promotion_code_limited' });
    await pool.query('UPDATE promotion_campaigns SET total_use_limit=10 WHERE id=$1', [goods.campaignId]);
    assert.equal((await quoteTwo({ goodsCoupon: { code: goodsCode } })).status, 429);
    assert.equal((await quoteTwo({ goodsCoupon: { grantId } })).status, 201, 'a held coupon stays usable');
    const orderWith = (goodsCoupon) => fetch(`${base}/customer/checkout/orders`, { method: 'POST',
      headers: { cookie: customer, origin, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      body: JSON.stringify({ reservationId: two.id, addressId: randomUUID(), expectedPayableWon: 1, selections: { goodsCoupon } }) });
    assert.equal((await orderWith({ code: 'NOPE-ORDER' })).status, 429, 'orders cannot be used to guess codes');
    const attempts = (await pool.query(`SELECT details::text AS details FROM audit_events
      WHERE actor_account_id=$1 AND action='promotion_code_rejected'`, [customerId])).rows;
    assert.equal(attempts.length, 10);
    assert.doesNotMatch(JSON.stringify(attempts), /NOPE/);
    await pool.query(`UPDATE audit_events SET occurred_at=now()-interval '16 minutes'
      WHERE actor_account_id=$1 AND action='promotion_code_rejected'`, [customerId]);
    assert.equal((await quoteTwo({ goodsCoupon: { code: goodsCode } })).status, 201);
    assert.equal((await orderWith({ code: 'NOPE-ORDER' })).status, 404);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM audit_events WHERE actor_account_id=$1
      AND action='promotion_code_rejected' AND occurred_at>now()-interval '15 minutes'`, [customerId])).rows[0].n, 1);
  } finally {
    if (app) await app.close();
    if (customerId) {
      await pool.query('DELETE FROM checkout_reservation_lines WHERE reservation_id IN (SELECT id FROM checkout_reservations WHERE account_id=$1)', [customerId]);
      await pool.query('DELETE FROM checkout_reservations WHERE account_id=$1', [customerId]);
      await pool.query('DELETE FROM customer_cart_items WHERE account_id=$1', [customerId]);
    }
    if (campaignIds.length) {
      await pool.query('DELETE FROM promotion_uses WHERE campaign_id=ANY($1::uuid[])', [campaignIds]);
      await pool.query('DELETE FROM promotion_grants WHERE version_id IN (SELECT id FROM promotion_versions WHERE campaign_id=ANY($1::uuid[]))', [campaignIds]);
      await pool.query('DELETE FROM promotion_codes WHERE version_id IN (SELECT id FROM promotion_versions WHERE campaign_id=ANY($1::uuid[]))', [campaignIds]);
      await pool.query('DELETE FROM promotion_versions WHERE campaign_id=ANY($1::uuid[])', [campaignIds]);
      await pool.query('DELETE FROM promotion_campaigns WHERE id=ANY($1::uuid[])', [campaignIds]);
    }
    if (secondaryProductId) {
      await pool.query('DELETE FROM product_publications WHERE product_id=$1', [secondaryProductId]);
      await pool.query(`DELETE FROM inventory_levels WHERE option_id IN
        (SELECT o.id FROM product_options o JOIN product_revisions r ON r.id=o.revision_id WHERE r.product_id=$1)`,
      [secondaryProductId]);
      await pool.query(`DELETE FROM product_options WHERE revision_id IN
        (SELECT id FROM product_revisions WHERE product_id=$1)`, [secondaryProductId]);
      await pool.query('DELETE FROM product_revisions WHERE product_id=$1', [secondaryProductId]);
      await pool.query('DELETE FROM products WHERE id=$1', [secondaryProductId]);
    }
    if (seeded) await runQaPublicFixture('reset', runId, process.env.DATABASE_URL);
    await pool.end();
  }
});
