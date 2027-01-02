import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SellerShippingPage, { SellerShippingView } from '../app/account/seller/shipping/page.tsx';
import AdminShippingPage, { AdminShippingView } from '../app/account/admin/shipping/page.tsx';

const policy = { feeWon: 3000, freeThresholdWon: 50000, cutoffTime: null, blockedPostalRanges: [] };

test('shipping pages do not expose policy details before the corresponding role is verified', () => {
  assert.match(renderToStaticMarkup(createElement(SellerShippingPage)), /판매자 권한 확인 중/);
  assert.match(renderToStaticMarkup(createElement(AdminShippingPage)), /운영자 권한 확인 중/);
});

test('seller sees current policy separately from a request awaiting operator approval', () => {
  const html = renderToStaticMarkup(createElement(SellerShippingView, {
    policy, requests: [{ id: 'request-a', status: 'pending', policy: { ...policy, feeWon: 2000 },
      requestedAt: '2026-09-27', decidedAt: null, decisionReason: null }],
    busy: false, onRequest: () => {},
  }));
  for (const label of ['현재 적용', '3,000원', '50,000원', '승인 대기', '2,000원', '배송 정책 변경 요청']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /name="feeWon"/);
  assert.doesNotMatch(html, /판매자 승인 완료 처리/);
});

test('operator sees global locks and seller-specific pending requests with explicit decisions', () => {
  const html = renderToStaticMarkup(createElement(AdminShippingView, {
    global: { policy, locks: { feeWon: false, freeThresholdWon: false, cutoffTime: false } },
    requests: [{ id: 'request-a', sellerId: 'seller-a', sellerName: '농가 A',
      policy: { ...policy, feeWon: 2000 }, requestedAt: '2026-09-27' }],
    busy: false, onSaveGlobal: () => {}, onApprove: () => {}, onReject: () => {},
  }));
  for (const label of ['관리자 전역 정책', '관리자 우선', '판매자 변경 요청', '농가 A', '2,000원', '승인', '반려 사유']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(readFileSync(new URL('../app/account/page.tsx', import.meta.url), 'utf8'), /\/account\/seller\/shipping/);
  assert.match(readFileSync(new URL('../app/account/page.tsx', import.meta.url), 'utf8'), /\/account\/admin\/shipping/);
});

test('seller request starts from the ranges the seller set, not the operator ranges', () => {
  const html = renderToStaticMarkup(createElement(SellerShippingView, {
    policy: { ...policy, blockedPostalRanges: [{ start: '63000', end: '63199' }] },
    sellerBlockedPostalRanges: [{ start: '63100', end: '63199' }],
    requests: [], busy: false, onRequest: () => {},
  }));
  assert.match(html, /<textarea[^>]*name="blockedPostalRanges"[^>]*>63100-63199<\/textarea>/);
  assert.match(html, /배송 불가 구간 1개/);
  const none = renderToStaticMarkup(createElement(SellerShippingView, {
    policy: { ...policy, blockedPostalRanges: [{ start: '63000', end: '63099' }] },
    sellerBlockedPostalRanges: [], requests: [], busy: false, onRequest: () => {},
  }));
  assert.match(none, /<textarea[^>]*name="blockedPostalRanges"[^>]*><\/textarea>/);
});

test('seller sees the request result once, right after the request button', () => {
  const html = renderToStaticMarkup(createElement(SellerShippingView, {
    policy, sellerBlockedPostalRanges: [], requests: [], busy: false, message: '요청 결과', onRequest: () => {},
  }));
  assert.match(html, /변경 요청 보내기<\/button><\/form><p role="status">요청 결과<\/p>/);
  assert.equal(html.split('요청 결과').length, 2);
  assert.doesNotMatch(readFileSync(new URL('../app/account/seller/shipping/page.tsx', import.meta.url), 'utf8'),
    /onRequest=\{requestChange\} \/>\{message/);
});
