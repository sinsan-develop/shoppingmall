import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdminMonitoringView } from '../app/account/admin/monitoring/page.tsx';

const overview = {
  asOf: '2026-10-06T06:00:00Z',
  summary: { orderCount: 3, goodsSalesWon: 57000, publishedOptionCount: 3,
    soldOutOptionCount: 1, claimCount: 1, pendingApprovalCount: 1, openQuestionCount: 1 },
  pendingApprovals: [{ id: 'approval-1',kind: 'stock',sellerId: 'seller-1',createdAt: '2026-10-06T06:00:00Z' }],
  stockIssues: [{ optionId: 'option-1',productId: 'product-1',sellerId: 'seller-1',sellableQuantity: 0 }],
  openQuestions: [{ id: 'question-1',productId: 'product-1',sellerId: 'seller-1',createdAt: '2026-10-06T06:00:00Z' }],
  openClaims: [{ id: 'claim-1',shipmentOrderId: 'shipment-1',sellerId: 'seller-1',status: 'REQUESTED',createdAt: '2026-10-06T06:00:00Z' }],
  failedPayments: [{ attemptId: 'attempt-1',orderId: 'order-1',status: 'DECLINED',
    orderStatus: 'PAID',amountScope: 'checkout_total',requestedWon: 39000,
    createdAt: '2026-10-06T06:00:00Z' }],
  unshipped: [{ shipmentOrderId: 'shipment-1',orderId: 'order-1',sellerId: 'seller-1',
    sellerName: '농가 A',status: 'DELAYED',expectedShipDate: '2026-10-07',paidAt: '2026-10-06T06:00:00Z' }],
};

test('monitoring view shows definitions, source links, exceptions, and filter controls', () => {
  const html = renderToStaticMarkup(createElement(AdminMonitoringView, {
    overview, from: '2026-10-06', to: '2026-10-06', sellerId: '',
    orderStatus: '', claimStatus: '', busy: false, error: '', onFilter: () => {},
  }));
  for (const label of ['관리자 관제', '상품매출', '배송비 제외', '주문 생성', '재고 이상',
    '승인 대기', '미처리 문의', '실패 결제', '미출고', '클레임', '57,000원', '농가 A',
    '통합 결제 요청액 39,000원', '결제완료(이전 실패 이력)'])
    assert.ok(html.includes(label), label);
  for (const href of ['/account/admin/proposals#stock-approval-1',
    '/account/admin/support/questions?id=question-1',
    '/account/admin/support/claims?id=claim-1',
    '/account/admin/fulfillment?id=shipment-1'])
    assert.ok(html.includes(href), href);
  assert.match(html, /<a class="text-link" href="\/account">내 계정으로<\/a>/);
  assert.match(html, /type="date"/);
  assert.match(html, /새로고침/);
});

test('monitoring view has explicit empty and error states', () => {
  const html = renderToStaticMarkup(createElement(AdminMonitoringView, {
    overview: { ...overview, pendingApprovals: [], stockIssues: [], openQuestions: [],
      openClaims: [], failedPayments: [], unshipped: [] },
    from: '2026-10-06', to: '2026-10-06', sellerId: '', orderStatus: '', claimStatus: '',
    busy: false, error: '조회에 실패했습니다', sellerError: '판매자 선택지를 불러오지 못했습니다',
    onFilter: () => {},
  }));
  assert.match(html, /조회에 실패했습니다/);
  assert.match(html, /판매자 선택지를 불러오지 못했습니다/);
  assert.match(html, /해당 항목이 없습니다/);
});

test('refresh submits the visible form so results never use hidden older conditions', () => {
  const html = renderToStaticMarkup(createElement(AdminMonitoringView, {
    overview, from: '2026-10-06', to: '2026-10-07', sellerId: '',
    orderStatus: '', claimStatus: '', busy: false, error: '', onFilter: () => {},
  }));
  assert.match(html, /<button[^>]*type="submit"[^>]*>새로고침<\/button>/);
});

test('results state the conditions they were queried with', () => {
  const view = (values) => renderToStaticMarkup(createElement(AdminMonitoringView, {
    overview, from: '2026-10-06', to: '2026-10-07', sellerId: '', orderStatus: '', claimStatus: '',
    sellers: [{ id: 'seller-1', displayName: '농가 A' }], busy: false, error: '', onFilter: () => {}, ...values,
  }));
  assert.ok(view({}).includes(
    '적용 조건: 2026-10-06 ~ 2026-10-07 · 판매자 전체 · 주문 상태 전체 · 클레임 상태 전체'));
  assert.ok(view({ sellerId: 'seller-1', orderStatus: 'PAID', claimStatus: 'REQUESTED' }).includes(
    '적용 조건: 2026-10-06 ~ 2026-10-07 · 판매자 농가 A · 주문 상태 PAID · 클레임 상태 REQUESTED'));
  assert.ok(view({ sellerId: 'seller-9' }).includes('판매자 seller-9 ·'));
  assert.equal(view({ overview: null }).includes('적용 조건'), false);
});
