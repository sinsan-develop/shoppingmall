import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PromotionUsageService } from '../src/promotions/usage-service.ts';

const [accountId, reservationId] = [randomUUID(), randomUUID()];
const expiresAt = new Date(Date.now() + 60_000);
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

// 실제 연결처럼 조회를 들어온 순서대로 하나씩 처리한다. BAD 쿠폰만 없는 코드로 답한다
function serialClient() {
  const ran = [];
  let last = Promise.resolve();
  function answer(sql, values) {
    if (sql.includes('FROM accounts')) return [{ id: accountId }];
    if (sql.includes('FROM checkout_reservations')) return [{ status: 'ACTIVE', expiresAt }];
    if (sql.includes('FROM promotion_codes')) return values[0].startsWith('BAD') ? []
      : [{ campaignId: randomUUID(), versionId: values[0], grantId: null }];
    if (sql.includes('FROM promotion_versions')) return [{ kind: values[0].startsWith('GOODS')
      ? 'goods_discount' : 'shipping_support', scope: 'all', targetIds: [],
    startAt: new Date(Date.now() - 60_000), endAt: expiresAt, minimumEligibleGoodsWon: 0,
    amountKind: 'fixed', amountValue: 1000, maxDiscountWon: null }];
    return [];
  }
  return { ran, query(sql, values) {
    last = last.then(turn).then(() => {
      ran.push(sql);
      const rows = answer(sql, values);
      return { rows, rowCount: rows.length };
    });
    return last;
  } };
}

for (const [position, codes] of Object.entries({
  first: ['BAD1', 'SHIP1', 'SHIP2'], middle: ['GOODS1', 'BAD1', 'SHIP2'], last: ['GOODS1', 'SHIP1', 'BAD1'],
})) {
  test(`no coupon lookup runs after the order is cancelled when the ${position} coupon is invalid`, async () => {
    const client = serialClient();
    const [goods, ...shipping] = codes;
    await assert.rejects(new PromotionUsageService({}).holdInTransaction(client, accountId, reservationId, {
      goodsCoupon: { code: goods },
      shippingCoupons: shipping.map((code, index) => ({ shipmentKey: `shipment-${index}`, selector: { code } })),
    }, randomUUID(), expiresAt), /Promotion unavailable/);
    await client.query('ROLLBACK');
    for (let count = 0; count < 20; count += 1) await turn();
    assert.equal(client.ran.at(-1), 'ROLLBACK');
    // 잘못된 쿠폰 뒤의 쿠폰은 조회하지 않는다
    assert.equal(client.ran.filter((sql) => sql.includes('FROM promotion_codes')).length, codes.indexOf('BAD1') + 1);
  });
}
