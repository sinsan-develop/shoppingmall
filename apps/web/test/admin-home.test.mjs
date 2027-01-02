import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AdminHomeView } from '../app/account/admin/home/page.tsx';
import { newId } from '../lib/new-id.ts';
import { confirmSavedDraft } from '../app/account/admin/home/save-response.ts';

test('operator home editor separates draft, preview, publication and restore', () => {
  const html = renderToStaticMarkup(createElement(AdminHomeView, {
    draft: { version: 2, payload: { menu: [], events: [], recommendations: [] } },
    categories: [], sellers: [], products: [], history: [], preview: null, busy: false,
    onChange: () => {}, onSave: () => {}, onPreview: () => {}, onPublish: () => {}, onRestore: () => {},
  }));
  for (const label of ['추가 메뉴', '기획전', '추천 상품', '편집본 저장', '미리보기', '고객 화면에 공개',
    '공개 이력', '한국시간', '상품 찾기']) assert.match(html, new RegExp(label));
  assert.match(html, /현재 공개본을 바꾸지 않습니다/);
  assert.doesNotMatch(html, /운영자 PIN|자동 송금/);
});

test('unsaved local edits cannot publish an older server draft', () => {
  const html = renderToStaticMarkup(createElement(AdminHomeView, {
    draft: { version: 2, payload: { menu: [], events: [], recommendations: [] } },
    categories: [], sellers: [], products: [], history: [], preview: null, busy: false, dirty: true,
    onChange: () => {}, onSave: () => {}, onPreview: () => {}, onPublish: () => {}, onRestore: () => {},
  }));
  assert.match(html, /저장하지 않은 변경사항/);
  assert.match(html, /disabled=""[^>]*>고객 화면에 공개<\/button>/);
});

test('preview names configured content and explains excluded targets before publish', () => {
  const event = { id: 'event-1', title: '제철 모음', description: '고른 상품', displayOrder: 0,
    startAt: '2026-10-01T01:00:00.000Z', endAt: '2026-10-02T01:00:00.000Z',
    productIds: ['product-1'], heroProductId: 'product-1', heroImageId: null };
  const payload = { menu: [{ id: 'menu-1', label: '제철 기획', displayOrder: 0, visible: true,
    target: { type: 'event', id: 'event-1' } }], events: [event], recommendations: ['product-1'] };
  const html = renderToStaticMarkup(createElement(AdminHomeView, {
    draft: { version: 2, payload }, categories: [], sellers: [], products: [
      { productId: 'product-1', title: '햇고추', sellerName: '진주농가' }],
    history: [], preview: { payload, excluded: [{ kind: 'event', id: 'event-1', reason: 'no_sellable_products' }] },
    busy: false, onChange: () => {}, onSave: () => {}, onPreview: () => {}, onPublish: () => {}, onRestore: () => {},
  }));
  assert.match(html, /미리보기 결과.*제철 기획.*제철 모음.*햇고추/s);
  assert.match(html, /기획전 · 제철 모음: 판매 가능한 상품이 없습니다/);
  assert.doesNotMatch(html, /no_sellable_products|event-1:/);
});

test('preview counts only what customers can see now and explains scheduled or hidden items', () => {
  const event = { id: 'future-event', title: '다음 기획전', description: '', displayOrder: 0,
    startAt: '2026-10-02T01:00:00.000Z', endAt: '2026-10-03T01:00:00.000Z',
    productIds: ['product-1'], heroProductId: 'product-1', heroImageId: null };
  const payload = { menu: [{ id: 'hidden-menu', label: '숨긴 메뉴', displayOrder: 0, visible: false,
    target: { type: 'event', id: 'future-event' } }], events: [event], recommendations: ['product-1'] };
  const html = renderToStaticMarkup(createElement(AdminHomeView, {
    draft: { version: 2, payload }, categories: [], sellers: [], products: [
      { productId: 'product-1', title: '햇고추', sellerName: '진주농가' }],
    history: [], preview: { payload, excluded: [
      { kind: 'event', id: 'future-event', reason: 'not_started' },
      { kind: 'menu', id: 'hidden-menu', reason: 'hidden' },
    ] }, busy: false, onChange: () => {}, onSave: () => {}, onPreview: () => {}, onPublish: () => {}, onRestore: () => {},
  }));
  assert.match(html, /지금 고객에게 표시: 메뉴 0개 · 기획전 0개 · 추천 1개/);
  assert.match(html, /다음 기획전 · 고객 화면 비노출/);
  assert.match(html, /숨긴 메뉴 · 고객 화면 비노출/);
});

test('home editor IDs use secure random bytes without requiring randomUUID on HTTP QA', () => {
  const id = newId((bytes) => bytes.fill(0));
  assert.match(id, /^00000000-0000-4000-8000-000000000000$/);
});

test('hero photo choices include thumbnails but never detail photos', () => {
  const event = { id: 'event-1', title: '제철', description: '', displayOrder: 0,
    startAt: '2026-10-01T01:00:00.000Z', endAt: '2026-10-02T01:00:00.000Z',
    productIds: ['product-1'], heroProductId: 'product-1', heroImageId: null };
  const html = renderToStaticMarkup(createElement(AdminHomeView, {
    draft: { version: 2, payload: { menu: [], events: [event], recommendations: [] } },
    categories: [], sellers: [], products: [{ productId: 'product-1', title: '햇고추', sellerName: '진주농가' }],
    heroImages: { 'product-1': [{ id: 'thumb-1', purpose: 'thumbnail' }, { id: 'detail-1', purpose: 'detail' }] },
    history: [], preview: null, busy: false,
    onChange: () => {}, onSave: () => {}, onPreview: () => {}, onPublish: () => {}, onRestore: () => {},
  }));
  assert.match(html, /<option value="thumb-1">사진 1<\/option>/);
  assert.doesNotMatch(html, /<option value="detail-1">/);
});

test('saved draft response distinguishes confirmed payload, recovered read and failed readback', async () => {
  const received = [];
  const draft = { version: 2, payload: { menu: [], events: [], recommendations: [] } };
  assert.equal(await confirmSavedDraft({ json: async () => draft }, async () => {
    throw new Error('reload should not run');
  }, (value) => received.push(value)), 'response');
  assert.deepEqual(received, [draft]);
  assert.equal(await confirmSavedDraft({ json: async () => { throw new Error('broken response'); } },
    async () => {}, () => { throw new Error('accept should not run'); }), 'reloaded');
  assert.equal(await confirmSavedDraft({ json: async () => { throw new Error('broken response'); } },
    async () => { throw new Error('offline'); }, () => { throw new Error('accept should not run'); }), 'unverified');
});

test('saving disables in-flight menu and event edits so the response cannot erase newer input', () => {
  const html = renderToStaticMarkup(createElement(AdminHomeView, {
    draft: { version: 1, payload: {
      menu: [{ id: 'menu-1', label: '제철', displayOrder: 0, visible: true, target: { type: 'catalog' } }],
      events: [{ id: 'event-1', title: '기획전', description: '', displayOrder: 0,
        startAt: '2026-10-01T00:00:00.000Z', endAt: '2026-10-02T00:00:00.000Z',
        productIds: [], heroProductId: '', heroImageId: null }], recommendations: [],
    } },
    categories: [], sellers: [], products: [], history: [], preview: null, busy: true,
    onChange: () => {}, onSave: () => {}, onPreview: () => {}, onPublish: () => {}, onRestore: () => {},
  }));
  assert.match(html, /<fieldset[^>]*disabled=""[^>]*><legend>메뉴 1<\/legend>/);
  assert.match(html, /<fieldset[^>]*disabled=""[^>]*><legend>기획전 1<\/legend>/);
});

function buttons(node, found = []) {
  if (Array.isArray(node)) node.forEach((item) => buttons(item, found));
  else if (node?.props) {
    if (node.type === 'button') found.push(node);
    buttons(node.props.children, found);
  }
  return found;
}
const empty = { menu: [], events: [], recommendations: [] };
const base = { draft: { version: 2, payload: empty }, categories: [], sellers: [], products: [],
  history: [], preview: null, busy: false, onChange: () => {}, onSave: () => {}, onPreview: () => {},
  onPublish: () => {}, onRestore: () => {} };

test('preview explains a broken link behind a hidden menu and names unsellable recommendations', () => {
  const payload = { menu: [{ id: 'menu-1', label: '봄나물', displayOrder: 0, visible: false,
    target: { type: 'product', id: 'gone' } }], events: [], recommendations: ['product-9'] };
  const html = renderToStaticMarkup(createElement(AdminHomeView, { ...base,
    draft: { version: 2, payload }, preview: { payload, excluded: [
      { kind: 'recommendation', id: 'product-9', reason: 'not_sellable', title: '지난 딸기' },
      { kind: 'menu', id: 'menu-1', reason: 'hidden_invalid_target' },
    ] } }));
  assert.match(html, /메뉴 · 봄나물: 숨긴 메뉴지만 연결 대상을 볼 수 없어 공개할 수 없습니다/);
  assert.match(html, /추천 상품 · 지난 딸기: 지금 판매할 수 없는 상품입니다/);
  assert.match(html, /<li>지난 딸기 · 고객 화면 비노출<\/li>/);
  assert.doesNotMatch(html, /hidden_invalid_target|not_sellable/);
});

test('reloading or restoring asks before unsaved edits are lost', () => {
  const calls = [];
  const asked = [];
  let answer = false;
  globalThis.window = { confirm: (text) => { asked.push(text); return answer; } };
  try {
    const press = (dirty, label) => buttons(AdminHomeView({ ...base, dirty,
      history: [{ id: 'old', publishedByAccountId: 'a', publishedAt: '2026-10-01T00:00:00Z' }],
      onReload: () => calls.push('reload'), onRestore: (id) => calls.push(id) }))
      .find((item) => item.props.children === label).props.onClick();
    press(true, '서버 내용 다시 불러오기');
    press(true, '이 공개본으로 복구');
    press(false, '이 공개본으로 복구');
    assert.deepEqual(calls, []);
    assert.match(asked[0], /저장하지 않은 편집/);
    assert.match(asked[1], /저장하지 않은 편집/);
    assert.doesNotMatch(asked[2], /저장하지 않은 편집/);
    press(false, '서버 내용 다시 불러오기');
    assert.equal(asked.length, 3);
    answer = true;
    press(true, '서버 내용 다시 불러오기');
    press(true, '이 공개본으로 복구');
    assert.deepEqual(calls, ['reload', 'reload', 'old']);
  } finally { delete globalThis.window; }
});
