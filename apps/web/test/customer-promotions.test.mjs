import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CartView, PromotionCheckoutView, submitOrderRequest } from '../app/cart/page.tsx';
import { couponTerms, orderRefused, quoteFailure, readable, shipmentLabels } from '../app/cart/coupon-text.ts';

const base = { shipments: [{ key: 'seller_direct:a', shippingMode: 'seller_direct', sellerId: 'a',
  goodsWon: 46000, shippingWon: 3000, totalWon: 49000, lines: [] }],
goodsWon: 46000, shippingWon: 3000, totalWon: 49000 };
const props = { base, coupons: [{ grantId: 'grant-1', campaignId: 'campaign-1',
  title: '제철 5천 원', rule: { kind: 'goods_discount', scope: 'all', amountKind: 'fixed', amountValue: 5000,
    maxDiscountWon: null, minimumEligibleGoodsWon: 0, endAt: '2026-12-24T09:00:00.000Z' } }], labels: new Map([['seller_direct:a', '판매자 직접 발송 1 · 고추']]),
  goodsGrantId: '', goodsCode: '', shippingChoices: {}, busy: false,
  onGoodsGrant: () => {}, onGoodsCode: () => {}, onShippingChoice: () => {}, onPreview: () => {} };

test('customer can select an owned coupon or enter a code and preview shipment totals', () => {
  const html = renderToStaticMarkup(createElement(PromotionCheckoutView, { ...props,
    quote: { ...base, discountWon: 5000, supportWon: 3000, payableGoodsWon: 41000,
      payableShippingWon: 0, payableTotalWon: 41000, zeroSupportShipmentKeys: [],
      shipments: [{ ...base.shipments[0], discountWon: 5000, supportWon: 3000,
        payableGoodsWon: 41000, payableShippingWon: 0, payableTotalWon: 41000 }] },
  }));
  for (const label of ['쿠폰', '코드', '견적 다시 확인', '제철 5천 원',
    '상품 할인 5,000원', '배송비 지원 3,000원', '예상 결제금액']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /예상 결제금액 <strong>41,000원<\/strong>/);
  assert.match(html, /name="goodsCode"/);
  assert.match(html, /주문·결제 완료가 아닙니다/);
  assert.doesNotMatch(html, /<button[^>]*>결제 완료<\/button>/);
});

test('free-shipping support is disabled without hiding the original cart quantity and remove controls', () => {
  const free = { ...base, shippingWon: 0, totalWon: 46000,
    shipments: [{ ...base.shipments[0], shippingWon: 0, totalWon: 46000 }] };
  const coupon = renderToStaticMarkup(createElement(PromotionCheckoutView,
    { ...props, base: free, coupons: [], quote: undefined }));
  assert.match(coupon, /무료배송 상품에는 배송비 지원이 적용되지 않습니다/);
  assert.match(coupon, /disabled=""/);
  const cart = renderToStaticMarkup(createElement(CartView, { items: [{ optionId: 'o1',
    productId: 'p1', title: '고추', optionName: '500g', quantity: 2,
    unitPriceWon: 23000, availability: 'available' }], quote: base, edits: {}, busy: '',
  message: '', loading: false, onEdit: () => {}, onSave: () => {}, onRemove: () => {} }));
  assert.match(cart, /수량 변경/);
  assert.match(cart, /제거/);
  assert.match(readFileSync(new URL('../app/cart/page.tsx', import.meta.url), 'utf8'),
    /\/customer\/checkout\/reservations\/\$\{encodeURIComponent\(reservation.id\)\}\/promotions\/quote/);
});

const labels = shipmentLabels([
  { key: 'seller_direct:a', shippingMode: 'seller_direct', lines: [{ optionId: 'o1' }] },
  { key: 'owool_fulfillment', shippingMode: 'owool_fulfillment', lines: [{ optionId: 'o2' }, { optionId: 'o3' }] },
  { key: 'seller_direct:b', shippingMode: 'seller_direct', lines: [{ optionId: 'gone' }] },
], new Map([['o1', '고추'], ['o2', '마늘'], ['o3', '양파']]));

test('every part of the cart names a shipment the same way', () => {
  assert.deepEqual([...labels.values()], ['판매자 직접 발송 1 · 고추', '어울몰 모아 발송 · 마늘·양파', '판매자 직접 발송 2']);
  const html = renderToStaticMarkup(createElement(PromotionCheckoutView, { ...props, labels,
    quote: { ...base, discountWon: 5000, supportWon: 0, payableGoodsWon: 41000, payableShippingWon: 3000,
      payableTotalWon: 44000, zeroSupportShipmentKeys: [], shipments: [{ ...base.shipments[0], discountWon: 5000,
        supportWon: 0, payableGoodsWon: 41000, payableShippingWon: 3000, payableTotalWon: 44000 }] } }));
  assert.equal(html.match(/판매자 직접 발송 1 · 고추/g).length, 2);
  assert.match(html, /제철 5천 원 — 5,000원 할인 · 12\. 24\. 18:00까지/);
});

test('coupon terms state the amount, minimum, target and end time', () => {
  const rule = { kind: 'goods_discount', scope: 'options', amountKind: 'percent', amountValue: 333, maxDiscountWon: 10000,
    minimumEligibleGoodsWon: 46000, endAt: '2026-12-24T09:00:00.000Z' };
  assert.equal(couponTerms(rule), '3.33% 할인(최대 10,000원) · 대상 상품 한정 · 46,000원 이상 · 12. 24. 18:00까지');
  assert.equal(couponTerms({ ...rule, kind: 'shipping_support', scope: 'all', amountKind: 'fixed', amountValue: 5000,
    maxDiscountWon: 2000, minimumEligibleGoodsWon: 0 }), '배송비 최대 2,000원 지원 · 12. 24. 18:00까지');
});

test('each refusal says which coupon failed and why', () => {
  const say = (reason, shipmentKey = null, more = {}) => quoteFailure(409, { reason, shipmentKey, ...more }, labels);
  assert.equal(say('ended'), '상품 할인 쿠폰: 사용 기간이 끝났습니다');
  assert.equal(say('not_started'), '상품 할인 쿠폰: 아직 사용 기간이 아닙니다');
  assert.equal(say('stopped'), '상품 할인 쿠폰: 운영자가 중지한 쿠폰입니다');
  assert.equal(say('used'), '상품 할인 쿠폰: 사용할 수 있는 횟수를 넘었습니다');
  assert.equal(say('sold_out'), '상품 할인 쿠폰: 준비된 수량이 모두 사용됐습니다');
  assert.equal(say('minimum', null, { minimumWon: 46000 }), '상품 할인 쿠폰: 대상 상품을 46,000원 이상 담아야 합니다');
  assert.equal(say('not_eligible', 'owool_fulfillment'),
    '어울몰 모아 발송 · 마늘·양파 배송비 지원: 쿠폰 대상 상품이 없습니다');
  assert.match(say('product'), /상품 판매 상태가 바뀌었습니다/);
  assert.match(say('reservation'), /재고 예약이 끝났습니다/);
  assert.match(quoteFailure(409, undefined, labels), /다시 확인해 주세요/);
  assert.match(quoteFailure(404, {}, labels), /없는 코드이거나 이 칸에 쓸 수 없는 쿠폰/);
  assert.match(quoteFailure(429, {}, labels), /15분 뒤/);
  assert.match(quoteFailure(401, {}, labels), /로그인/);
});

test('a lost connection is never shown as raw browser text', () => {
  assert.equal(readable(new TypeError('Failed to fetch'), '다시 눌러 주세요'), '다시 눌러 주세요');
  assert.equal(readable(new Error('구매자 역할로 로그인해 주세요'), '다시 눌러 주세요'), '구매자 역할로 로그인해 주세요');
});

test('only a definite order refusal is marked, so an unknown result keeps its quote for a safe retry', async () => {
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const fail = (status) => submitOrderRequest('http://127.0.0.1:9092', storage, { reservationId: 'r', addressId: 'a',
    selections: {}, expectedPayableWon: 1 }, async () => Response.json({}, { status })).catch((error) => error);
  assert.deepEqual([orderRefused(await fail(409)), orderRefused(await fail(404)), orderRefused(await fail(429)),
    orderRefused(await fail(503))], [true, true, true, false]);
  assert.match((await fail(429)).message, /15분 뒤/);
});

test('coupons come before the order button and disappear once the order exists', () => {
  const quote = { ...base, shipments: [{ ...base.shipments[0], lines: [{ optionId: 'o1' }] }] };
  const cart = (pendingOrder) => renderToStaticMarkup(createElement(CartView, { items: [], edits: {}, busy: '', message: '',
    loading: false, quote, reservation: { id: 'r1', status: 'ACTIVE', expiresAt: '2026-10-05T00:00:00Z', lines: [], quote },
    onEdit() {}, onSave() {}, onRemove() {}, onSubmitOrder() {}, addresses: [], pendingOrder,
    refundOrderHistory: createElement('p', null, 'HISTORY') }, createElement('p', null, 'COUPONS')));
  const before = cart();
  assert.ok(before.indexOf('COUPONS') < before.indexOf('결제대기 주문 생성'));
  assert.ok(before.indexOf('COUPONS') < before.indexOf('HISTORY'));
  const after = cart({ id: 'o', reservationId: 'r1', status: 'PENDING_PAYMENT', payableWon: 41000, goodsDiscountWon: 5000,
    shippingSupportWon: 3000, expiresAt: '2026-10-05T00:00:00Z', shipments: [] });
  assert.doesNotMatch(after, /COUPONS/);
  assert.match(after, /상품 할인 5,000원 · 배송비 지원 3,000원이 적용됐습니다/);
});

test('changing a coupon or holding stock again clears the previous coupon message', () => {
  const source = readFileSync(new URL('../app/cart/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /function changeCoupon\(.*\) \{\s*apply\(\); setPromotionQuote\(undefined\); setPromotionMessage\(''\);/);
  assert.equal(source.match(/changeCoupon\(\(\) =>/g).length, 3);
  assert.match(source, /setShippingChoices\(\{\}\); setPromotionQuote\(undefined\); setPromotionMessage\(''\);/);
});
