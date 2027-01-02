import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AdminPromotionsPage, { AdminPromotionsView, promotionAmount, promotionConflictMessage } from '../app/account/admin/promotions/page.tsx';

test('operator promotion page is private until admin session verification', () => {
  assert.match(renderToStaticMarkup(createElement(AdminPromotionsPage)), /운영자 권한 확인 중/);
  assert.match(readFileSync(new URL('../app/account/page.tsx', import.meta.url), 'utf8'),
    /\/account\/admin\/promotions/);
});

test('operator can see campaign version, rules, limits, issue count and explicit actions', () => {
  const html = renderToStaticMarkup(createElement(AdminPromotionsView, {
    campaigns: [{ id: 'campaign-1', title: '제철 할인', kind: 'goods_discount', status: 'active',
      directIssueLimit: 2, totalUseLimit: 10, perAccountUseLimit: 1,
      versionId: 'version-1', version: 2, scope: 'all', targetIds: [],
      startsAt: '2026-10-01T00:00:00Z', endsAt: '2026-11-01T00:00:00Z',
      amountKind: 'fixed', amountValue: 5000, minimumEligibleGoodsWon: 30000,
      codes: [{ code: 'HARVEST1', version: 1 }, { code: 'HARVEST2', version: 2 }],
      maxDiscountWon: 4000, directIssuedCount: 1, activeUseCount: 0 }],
    busy: false, onCreate: () => {}, onVersion: () => {}, onStop: () => {}, onGrant: () => {},
  }));
  for (const label of ['프로모션 등록', '새 버전', '직접 발행', '중지', '제철 할인',
    '5,000원', '30,000원', '발행 1', '사용 0',
    '최대 혜택액 4,000원', '공용 코드 HARVEST1\\(버전 1\\), HARVEST2\\(버전 2\\)']) assert.match(html, new RegExp(label));
  assert.match(html, /name="accountId"/);
  assert.match(html, /name="reason"/);
  assert.doesNotMatch(html, /자동 송금|결제 완료/);
});

test('fixed-amount promotion accepts the displayed whole-won default in a browser form', () => {
  const html = renderToStaticMarkup(createElement(AdminPromotionsView, {
    campaigns: [], busy: false, onCreate: () => {}, onVersion: () => {}, onStop: () => {}, onGrant: () => {},
  }));
  assert.match(html, /id="promotion-new-amount"[^>]*min="1"[^>]*step="1"[^>]*value="5000"/);
});

const view = (campaigns) => renderToStaticMarkup(createElement(AdminPromotionsView, {
  campaigns, busy: false, onCreate: () => {}, onVersion: () => {}, onStop: () => {}, onGrant: () => {},
}));
const campaign = { id: 'campaign-1', title: '제철 할인', kind: 'shipping_support', status: 'active',
  directIssueLimit: null, totalUseLimit: 10, perAccountUseLimit: 1, versionId: 'version-1', version: 1,
  scope: 'all', targetIds: [], startsAt: '2026-10-01T00:00:00Z', endsAt: '2026-11-01T00:00:00Z',
  amountKind: 'fixed', amountValue: 3000, minimumEligibleGoodsWon: 0, maxDiscountWon: null,
  codes: [], directIssuedCount: 0, activeUseCount: 0 };

test('every rate the browser form allows becomes a whole number of basis points', () => {
  for (let point = 1; point <= 10000; point += 1)
    assert.equal(promotionAmount((point / 100).toFixed(2), 'percent'), point);
  assert.equal(promotionAmount('1.1', 'percent'), 110);
  assert.equal(promotionAmount('5000', 'fixed'), 5000);
});

test('changing the benefit kind restarts the amount from the default of that kind', () => {
  assert.match(readFileSync(new URL('../app/account/admin/promotions/page.tsx', import.meta.url), 'utf8'),
    /<input key=\{kind\} id=\{`\$\{prefix\}-amount`\}/);
});

test('a new version shows its benefit kind as fixed and still sends it', () => {
  const html = view([campaign]);
  assert.match(html, /<select id="version-campaign-1-kind" disabled=""/);
  assert.match(html, /<input type="hidden" name="kind" value="shipping_support"\/>/);
  assert.match(html, /혜택 종류는 바꿀 수 없습니다/);
  assert.match(html, /<select id="promotion-new-kind" name="kind">/);
});

test('a promotion nobody can receive is explained but not blocked', () => {
  const html = view([campaign]);
  assert.match(html, /공용 코드와 직접 발행 한도를 모두 비우면/);
  assert.match(html, /공용 코드 없음/);
  assert.match(html, /고객이 받을 방법이 없습니다/);
  assert.doesNotMatch(view([{ ...campaign, codes: [{ code: 'SHIP2026', version: 1 }] }]), /이 프로모션은 공용 코드도/);
  assert.doesNotMatch(view([{ ...campaign, directIssueLimit: 5 }]), /이 프로모션은 공용 코드도/);
  assert.match(html, /<button type="submit" class="primary-button">프로모션 등록/);
});

test('a refused promotion change names the actual cause', () => {
  assert.match(promotionConflictMessage('Promotion code exists'), /이미 쓰인 공용 코드/);
  assert.match(promotionConflictMessage('Promotion already granted'), /이미 이 버전의 쿠폰을 발행한 고객/);
  assert.match(promotionConflictMessage('Promotion stopped'), /중지된 프로모션/);
  assert.match(promotionConflictMessage('Promotion limit reached'), /직접 발행 한도를 모두/);
  for (const unknown of [undefined, 'toString', 'other'])
    assert.equal(promotionConflictMessage(unknown), '한도·중지 상태가 바뀌었습니다. 목록을 확인해 주세요');
});
