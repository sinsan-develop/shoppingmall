import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SellerSupportPage, { questionReplyConflictMessage, SellerSupportView } from '../app/account/seller/support/page.tsx';

const question = { id: 'q-1',productId: 'product-a',body: '구매 전 문의',status: 'ANSWERED',
  messages: [{ id: 'm-1',authorRole: 'seller',body: '첫 답변',
    createdAt: '2026-10-07T00:00:00Z',events: [{ action: 'SUBMITTED' }] }] };

test('seller support shows owned question history and sends append-only replies', () => {
  assert.match(renderToStaticMarkup(createElement(SellerSupportPage)), /판매자 권한 확인 중/);
  assert.match(readFileSync(new URL('../app/account/page.tsx',import.meta.url),'utf8'),
    /\/account\/seller\/support/);
  const html = renderToStaticMarkup(createElement(SellerSupportView, {
    items: [{ ...question,createdAt: '2026-10-07T00:00:00Z' }],selected: question,
    busy: false,message: '',nextCursor: 'next',onMore: () => {},onSelect: () => {},
    onReply: () => {},
  }));
  for (const label of ['상품 문의','구매 전 문의','첫 답변','추가 답변','더보기',
    '관리자 공개 승인 후']) assert.match(html,new RegExp(label));
  const source = readFileSync(new URL('../app/account/seller/support/page.tsx',
    import.meta.url),'utf8');
  assert.match(source,/seller\/support\/questions/);
  assert.match(source,/idempotency-key/);
  assert.match(source,/credentials: 'include'/);
});

const view = (selected) => renderToStaticMarkup(createElement(SellerSupportView, {
  items: [{ ...selected,createdAt: '2026-10-07T00:00:00Z' }],selected,busy: false,message: '',
  nextCursor: null,onMore: () => {},onSelect: () => {},onReply: () => {},
}));

test('seller sees the product name and is told the asking customer reads the answer at once', () => {
  const html = view({ ...question,productName: '햇사과' });
  assert.equal(html.match(/상품 햇사과/g).length,2);
  assert.match(html,/등록하면 질문한 고객이 바로 볼 수 있습니다/);
  assert.match(view(question),/상품 product-a/,'an older response still names the product by number');
});

test('a hidden question offers no reply and a refused reply says why', () => {
  const html = view({ ...question,status: 'HIDDEN',messages: [{ ...question.messages[0],
    events: [{ action: 'PUBLISHED' },{ action: 'HIDDEN' }] }] });
  assert.doesNotMatch(html,/답변 등록|관리자 공개 승인/);
  assert.match(html,/관리자 숨김/);
  assert.match(questionReplyConflictMessage('Question hidden'),/숨긴 문의/);
  assert.match(questionReplyConflictMessage(undefined),/충돌했습니다/);
});

test('the reply box empties after saving and never follows another question', () => {
  const source = readFileSync(new URL('../app/account/seller/support/page.tsx',import.meta.url),'utf8');
  assert.match(source,/<form key=\{selected\.id\}/);
  assert.match(source,/if \(body && await onReply\(body\)\) form\.reset\(\)/);
});
