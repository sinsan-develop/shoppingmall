import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CustomerQuestionDetail, CustomerQuestionListView, questionFailure } from
  '../app/account/customer/question-panel.tsx';
import { QuestionNotice } from '../app/products/[productId]/questions.tsx';

const item = { id: 'question-1', productId: 'product-1', body: '보관은 냉장인가요?', status: 'OPEN',
  createdAt: '2026-12-22T15:30:00Z' };
const list = (props) => renderToStaticMarkup(createElement(CustomerQuestionListView, { items: [item],
  nextCursor: null, busy: false, message: '', onSelect: () => {}, onRefresh: () => {}, onMore: () => {}, ...props }));
const answer = (id, body, ...actions) => ({ id, body, authorRole: 'seller', createdAt: '2026-12-23T01:00:00Z',
  events: actions.map(([action, occurredAt]) => ({ action, occurredAt })) });
const detail = (value, product = { title: '햇마늘' }) => renderToStaticMarkup(createElement(CustomerQuestionDetail,
  // 상세 API는 접수 시각을 주지 않는다
  { question: { ...item, createdAt: undefined, messages: [], ...value }, product }));

test('own questions are listed with a Korean status and the time asked', () => {
  const html = list({ selectedId: 'question-1', nextCursor: 'more' });
  for (const text of ['보관은 냉장인가요?', '답변 대기', '2026. 12. 23.', 'aria-pressed="true"', '이전 문의 더 보기'])
    assert.ok(html.includes(text), text);
  for (const [status, label] of Object.entries({ ANSWERED: '답변 완료', PUBLISHED: '답변 완료', HIDDEN: '비공개 처리' })) {
    const shown = list({ items: [{ ...item, status }] });
    assert.ok(shown.includes(label), label);
    assert.equal(shown.includes(status), false, status);
  }
  assert.doesNotMatch(list({ items: [{ ...item, status: 'NEW_CODE' }] }), /NEW_CODE/);
  assert.match(list({ items: [] }), /접수한 문의가 없습니다/);
  assert.doesNotMatch(list({ items: [], busy: true }), /접수한 문의가 없습니다/);
  assert.doesNotMatch(list({ items: [], message: '실패' }), /접수한 문의가 없습니다/);
});

test('a seller answer shows before the administrator publishes it', () => {
  const html = detail({ status: 'ANSWERED', messages: [answer('a', '냉장 보관하세요', ['SUBMITTED', '2026-12-23T01:00:00Z'])] });
  for (const text of ['햇마늘', 'href="/products/product-1"', '냉장 보관하세요', '판매자 답변', '오전 10:00'])
    assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /상품 화면에 공개된 답변|SUBMITTED|seller/);
  assert.match(detail({}), /아직 답변이 없습니다/);
  assert.doesNotMatch(detail({}), /Invalid Date/);
});

test('only the answer published last is marked as public', () => {
  const first = answer('a', '첫 답변', ['SUBMITTED', '2026-12-23T01:00:00Z'], ['PUBLISHED', '2026-12-23T02:00:00Z']);
  const second = answer('b', '고친 답변', ['SUBMITTED', '2026-12-23T03:00:00Z'], ['PUBLISHED', '2026-12-23T04:00:00Z']);
  const html = detail({ status: 'PUBLISHED', messages: [first, second] });
  assert.equal(html.split('상품 화면에 공개된 답변').length, 2);
  assert.ok(html.indexOf('상품 화면에 공개된 답변') > html.indexOf('첫 답변'));
  const hidden = answer('b', '고친 답변', ['PUBLISHED', '2026-12-23T04:00:00Z'], ['HIDDEN', '2026-12-23T05:00:00Z']);
  assert.doesNotMatch(detail({ status: 'HIDDEN', messages: [first, hidden] }), /상품 화면에 공개된 답변/);
});

test('a product that left the shop is not offered as a link', () => {
  const html = detail({}, null);
  assert.match(html, /지금은 볼 수 없는 상품/);
  assert.doesNotMatch(html, /href="\/products/);
});

test('failures say what to do and the panel is part of my shopping', () => {
  for (const status of [401, 403]) assert.match(questionFailure(status), /다시 로그인/);
  assert.match(questionFailure(404), /본인 문의를 찾을 수 없습니다/);
  assert.match(questionFailure(503), /잠시 후 다시/);
  assert.match(readFileSync(new URL('../app/account/customer/page.tsx', import.meta.url), 'utf8'), /<CustomerQuestionPanel\b/);
});

test('product question notices link to sign-in and to my questions', () => {
  const notice = (kind) => renderToStaticMarkup(createElement(QuestionNotice, { kind }));
  assert.match(notice('login'), /구매자 로그인 후[\s\S]*href="\/login" target="_blank"/);
  assert.match(notice('accepted'), /문의를 접수했습니다[\s\S]*href="\/account\/customer"[\s\S]*내 문의/);
  assert.match(notice('blank'), /문의 내용을 입력해 주세요/);
});
