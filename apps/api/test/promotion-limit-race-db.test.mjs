import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { CheckoutReservations } from '../src/checkout/reservation-service.ts';
import { submitPendingOrder } from '../src/orders/service.ts';
import { addAddress, cleanups, outcomes, overlap, withCatalog } from '../test-support/lock-order.mjs';

const skip = !process.env.DATABASE_URL;

async function addCampaign(pool, admin, totalUseLimit) {
  const id = (await pool.query(`INSERT INTO promotion_campaigns
    (title,kind,total_use_limit,per_account_use_limit,created_by_account_id)
    VALUES ('QA 동시 사용','goods_discount',$1,1,$2) RETURNING id`, [totalUseLimit, admin.accountId])).rows[0].id;
  cleanups.push(async (db) => {
    await db.query('DELETE FROM promotion_codes WHERE version_id IN (SELECT id FROM promotion_versions WHERE campaign_id=$1)', [id]);
    await db.query('DELETE FROM promotion_versions WHERE campaign_id=$1', [id]);
    await db.query('DELETE FROM promotion_campaigns WHERE id=$1', [id]);
  });
  const versionId = (await pool.query(`INSERT INTO promotion_versions
    (campaign_id,version,scope,starts_at,ends_at,amount_kind,amount_value,created_by_account_id)
    VALUES ($1,1,'all',now()-interval '1 hour',now()+interval '1 day','fixed',1000,$2) RETURNING id`,
  [id, admin.accountId])).rows[0].id;
  const code = `QA${randomBytes(6).toString('hex').toUpperCase()}`;
  await pool.query('INSERT INTO promotion_codes(version_id,code) VALUES ($1,$2)', [versionId, code]);
  return { id, code };
}

/** 같은 실행의 QA 상품(제목 앞 'qa-실행번호-')만 쓴다. 서로 다른 두 고객이 서로 다른 상품을 같은 쿠폰으로 주문한다. 앞 주문이 계정을 잠근 직후 뒤 주문을 시작한다. */
async function orderTogether({ pool, buyerId, seller, admin, productId, reserve }, totalUseLimit) {
  const campaign = await addCampaign(pool, admin, totalUseLimit);
  const other = (await pool.query(`SELECT o.id FROM product_publications p
    JOIN product_revisions r ON r.id=p.revision_id JOIN product_options o ON o.revision_id=r.id
    WHERE r.shipping_mode='seller_direct' AND p.product_id<>$1 
      AND left(r.title,12)=(SELECT left(title,12) FROM product_revisions WHERE product_id=$1 LIMIT 1) ORDER BY r.title LIMIT 1`,
  [productId])).rows[0].id;
  await pool.query('INSERT INTO customer_cart_items(account_id,option_id,quantity) VALUES ($1,$2,1)',
    [seller.accountId, other]);
  const holds = [[buyerId, await reserve()],
    [seller.accountId, (await new CheckoutReservations(pool).start(seller.accountId, randomUUID())).id]];
  const requests = await Promise.all(holds.map(async ([accountId, reservationId]) => {
    const goods = (await pool.query(`SELECT sum(l.quantity*o.price_won)::int AS won FROM checkout_reservation_lines l
      JOIN product_options o ON o.id=l.option_id WHERE l.reservation_id=$1`, [reservationId])).rows[0].won;
    return [accountId, { reservationId, addressId: await addAddress(pool, accountId),
      selections: { goodsCoupon: { code: campaign.code } }, expectedPayableWon: goods + 3000 - 1000,
      idempotencyKey: randomUUID() }];
  }));
  const results = await overlap(pool, 'SELECT id FROM accounts WHERE id=$1 FOR NO KEY UPDATE',
    (pausing) => submitPendingOrder(pausing, ...requests[0]),
    () => submitPendingOrder(pool, ...requests[1]), { mustWait: false });
  const used = (await pool.query(`SELECT count(*)::int AS n FROM promotion_uses
    WHERE campaign_id=$1 AND status IN ('HELD','USED')`, [campaign.id])).rows[0].n;
  // 연결을 돌려준 뒤 남은 잠금이 있으면 다음 주문이 멈춘다
  const left = (await pool.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory'
    AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).rows[0].n;
  return { outcomes: outcomes(results), used, left };
}

test('two customers ordering together cannot use a coupon more than its total limit', { skip },
  () => withCatalog(async (qa) => {
    assert.deepEqual(await orderTogether(qa, 1), { outcomes: ['ok', 'Promotion conflict'], used: 1, left: 0 });
  }));

test('two customers ordering together both use a coupon that has room for both', { skip },
  () => withCatalog(async (qa) => {
    assert.deepEqual(await orderTogether(qa, 2), { outcomes: ['ok', 'ok'], used: 2, left: 0 });
  }));
