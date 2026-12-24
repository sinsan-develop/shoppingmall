import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { canEditReview,createReviewImageUploadKeys,reviewStatusLabel,CustomerSupportLine,
  CustomerReviewImages,hiddenReviewReason,reviewSaveFailure,reviewImageFailure } from
  '../app/account/customer/support-line.tsx';

const line = { productId: 'product-a',optionId: 'option-a',productName: '가상 고추',
  optionName: '기본',quantity: 2,remainingQuantity: 2 };

test('customer line actions require SHIPPED display and explicit manual confirmation', () => {
  const ready = renderToStaticMarkup(createElement(CustomerSupportLine, {
    orderId: 'order-a',shipmentOrderId: 'shipment-a',status: 'READY',line,
  }));
  assert.doesNotMatch(ready,/구매확정/);
  const shipped = renderToStaticMarkup(createElement(CustomerSupportLine, {
    orderId: 'order-a',shipmentOrderId: 'shipment-a',status: 'SHIPPED',line,
  }));
  for (const label of ['가상 고추','구매확정',
    '배송 완료를 자동 추정하지 않습니다']) assert.match(shipped,new RegExp(label));
  assert.doesNotMatch(shipped,/클레임 접수|반품|교환/);
  assert.match(shipped,/<button[^>]*disabled[^>]*>구매확정<\/button>/);
  assert.match(shipped,/구매확정 상태 확인 중/);
  const source = readFileSync(new URL('../app/account/customer/support-line.tsx',
    import.meta.url),'utf8');
  for (const path of ['customer/support/confirmations','customer/support/reviews'])
    assert.match(source,new RegExp(path));
  assert.doesNotMatch(source,/customer\/support\/claims/);
  assert.match(source,/idempotency-key/);
});

test('customer order page mounts purchase confirmation beside existing claim flow', () => {
  const source = readFileSync(new URL('../app/account/customer/order-panel.tsx',import.meta.url),'utf8');
  assert.match(source,/import \{ CustomerSupportLine \} from '\.\/support-line'/);
  assert.match(source,/<CustomerSupportLine\b/);
  assert.match(source,/<CustomerClaimLine\b/);
});

test('existing review editor waits for matching detail instead of submitting empty content', () => {
  const pending = { id: 'confirmation-a',reviewId: 'review-a',reviewStatus: 'PENDING' };
  assert.equal(canEditReview(pending,undefined),false);
  assert.equal(canEditReview(pending,{ id: 'review-b',rating: 5,body: 'old',status: 'PENDING' }),false);
  assert.equal(canEditReview(pending,{ id: 'review-a',rating: 5,body: 'loaded',status: 'PENDING' }),true);
  assert.equal(canEditReview(pending,{ id: 'review-a',rating: 5,body: 'hidden',status: 'HIDDEN' }),false);
  assert.equal(canEditReview({ ...pending,reviewId: null },undefined),true);
  assert.equal(canEditReview(null,undefined),false);
});

test('review image upload reuses its idempotency key only for the same review and file', () => {
  let issued = 0;
  const keys = createReviewImageUploadKeys(() => `key-${++issued}`);
  const file = { name:'가상.png',type:'image/png',size:44,lastModified:5 };
  assert.equal(keys.forFile('review-a',file),'key-1');
  assert.equal(keys.forFile('review-a',{ ...file }),'key-1');
  assert.equal(keys.forFile('review-b',file),'key-2');
  assert.equal(keys.forFile('review-a',{ ...file,size:45 }),'key-3');
});

test('customer review status uses Korean labels rather than database enums', () => {
  assert.equal(reviewStatusLabel(null),'미작성');
  assert.equal(reviewStatusLabel('PENDING'),'검토 대기');
  assert.equal(reviewStatusLabel('APPROVED'),'공개됨');
  assert.equal(reviewStatusLabel('HIDDEN'),'숨김');
  assert.equal(reviewStatusLabel('UNKNOWN'),'상태 확인 중');
});

test('customer review form offers an image upload through the existing scoped API', () => {
  const source = readFileSync(new URL('../app/account/customer/support-line.tsx',import.meta.url),'utf8');
  assert.match(source,/customer\/support\/reviews\/\$\{encodeURIComponent\(review\.id\)\}\/images/);
  assert.match(source,/name="review-image" type="file"/);
  assert.match(source,/accept="image\/png,image\/jpeg,image\/webp"/);
  assert.match(source,/5 \* 1024 \* 1024/);
  assert.match(source,/'idempotency-key': key/);
  assert.match(source,/review\.images\.map/);
});

test('hidden own review keeps its persisted private photo preview without an upload action', () => {
  const review = { id:'review-a',rating:5,body:'본인 후기',status:'HIDDEN',
    images:[{ id:'image-a',sizeBytes:44,scanStatus:'PASS' }] };
  assert.equal(canEditReview({ id:'confirmation-a',reviewId:review.id,
    reviewStatus:'HIDDEN' },review),false);
  const html = renderToStaticMarkup(createElement(CustomerReviewImages,{ review,
    origin:'http://127.0.0.1:9092' }));
  assert.match(html,/사진 1/);
  assert.match(html,/customer\/support\/reviews\/review-a\/images\/image-a\/preview/);
  assert.doesNotMatch(html,/사진 추가|사진 등록/);
});

test('own review photos are told apart by picture and order, not by bytes', () => {
  const images = ['a','b'].map((id) => ({ id,sizeBytes:1694,scanStatus:id === 'a' ? 'PASS' : 'PENDING' }));
  const html = renderToStaticMarkup(createElement(CustomerReviewImages,{ origin:'http://127.0.0.1:9092',
    review:{ id:'review-a',rating:5,body:'후기',status:'PENDING',images } }));
  for (const label of ['사진 1','사진 2','확인됨','확인 대기','사진을 불러오는 중'])
    assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/바이트|1694/);
});

test('a hidden review shows the latest reason the operator left', () => {
  const event = (action,reason) => ({ action,reason });
  assert.equal(hiddenReviewReason([event('CREATED',null),event('HIDDEN','첫 사유'),event('HIDDEN','광고성 내용')]),'광고성 내용');
  assert.equal(hiddenReviewReason([event('CREATED',null)]),undefined);
  assert.equal(hiddenReviewReason(undefined),undefined);
});

test('review and photo failures say what to do next', () => {
  assert.match(reviewSaveFailure(401),/다시 로그인/);
  assert.match(reviewSaveFailure(404),/본인 구매확정 또는 리뷰/);
  assert.match(reviewSaveFailure(503),/같은 내용으로 다시 시도/);
  assert.match(reviewImageFailure(400),/사진 파일을 읽을 수 없습니다.*다른 사진/);
  assert.doesNotMatch(reviewImageFailure(400),/같은 사진/);
  assert.match(reviewImageFailure(409,'image_limit'),/최대 5장/);
  assert.doesNotMatch(reviewImageFailure(409,'support_conflict'),/5장/);
  assert.match(reviewImageFailure(413),/5MiB/);
  assert.match(reviewImageFailure(401),/다시 로그인/);
  assert.match(reviewImageFailure(500),/같은 사진으로 다시 시도/);
});
