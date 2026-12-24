// R3·R4: 상품 등록·심사·재고, 배송 정책, 프로모션, 홈 전시
import assert from 'node:assert/strict';
import { open, root, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
const draft = async ({ category, title, text, origin, mode, options, photo }) => {
  await ui.says('내 상품 초안'); await new Promise((resolve) => { setTimeout(resolve, 1500); });
  if (await ui.has(`${title} · 승인 대기`)) return; // 이어서 실행할 때는 마친 상품을 건너뛴다
  if (!await ui.has(`${title} · 초안`)) await create({ category, title, text, origin, mode, options });
  await ui.fill('사진 용도', '대표 사진', { within: `${title} · 초안` });
  if (!Number(sql(`SELECT count(*) FROM product_images i JOIN product_revisions r ON r.id=i.revision_id WHERE r.status='draft' AND r.title='${title}'`))) {
    await ui.fill('상품 사진(PNG·JPEG·WebP, 최대 5MB)', `${root}/${photo}`, { within: `${title} · 초안` });
    await ui.press('사진 업로드', { within: `${title} · 초안` }); await ui.says('사진을 비공개로 저장했습니다');
  }
  await ui.press('등록 사진 관리', { within: `${title} · 초안` }); await ui.says('1번 · image/'); await ui.press('사진 순서 저장', { within: `${title} · 초안` }); await ui.says('사진의 용도와 순서를 저장했습니다');
  await ui.press('승인 요청', { within: `${title} · 초안` }); await ui.says('관리자 승인을 요청했습니다');
};
const create = async ({ category, title, text, origin, mode, options }) => {
  await ui.fill('상품 소분류', category); await ui.fill('상품명', title); await ui.fill('상품 설명', text); await ui.fill('산지', origin); await ui.fill('발송 방식', mode);
  for (const [i, [name, price]] of options.entries()) { if (i) await ui.press('옵션 추가'); await ui.fill(`옵션 이름 ${i + 1}`, name); await ui.fill(`가격(원) ${i + 1}`, price); }
  await ui.press('초안 저장'); await ui.says('초안을 저장했습니다');
};
const review = async (title) => { await ui.press('심사 사진 보기', { within: title }); await ui.press('상품 승인', { within: title }); await ui.says('검사를 통과한 상품을 승인·공개', 90000); };
await run('r3', ui, {
  'R3a sellers register products with photos': async () => {
    await ui.login('sellera', '판매자'); await ui.menu('상품 초안 등록');
    await draft({ category: '과일', title: '햇살 사과', text: '아침에 딴 사과입니다', origin: '경북', mode: '판매자 직접 발송', options: [['3kg', 24000], ['5kg', 38000]], photo: 'apple.png' });
    await draft({ category: '김치', title: '묵은지', text: '일 년 익힌 김치입니다', origin: '전남', mode: '어울몰 모아 발송', options: [['1kg', 12000]], photo: 'pepper.png' });
    await ui.login('sellerb', '판매자'); await ui.menu('상품 초안 등록');
    await draft({ category: '곡물', title: '들녘 쌀', text: '올해 거둔 쌀입니다', origin: '충남', mode: '판매자 직접 발송', options: [['10kg', 35000]], photo: 'rice.png' });
    await ui.shot('r3-draft'); return sql(`SELECT count(*) FROM product_revisions WHERE status='pending'`);
  },
  'R3b admin rejects one and approves the others': async () => {
    await ui.login('admin', '운영자'); await ui.menu('상품 요청 검토'); await ui.says('햇살 사과');
    await ui.fill('반려 사유', '산지를 시군까지 적어 주세요', { within: '햇살 사과' }); await ui.press('반려', { within: '햇살 사과' }); await ui.says('반려 사유와 운영 이력을 기록했습니다');
    await review('묵은지'); await review('들녘 쌀'); await ui.shot('r3-review');
  },
  'R3c a rejected product cannot be found by its seller, so it is registered again': async () => {
    await ui.login('sellera', '판매자'); await ui.menu('상품 초안 등록'); await ui.says('묵은지 · 판매 중');
    const visible = (await ui.body()).includes('산지를 시군까지 적어 주세요');
    await draft({ category: '과일', title: '햇살 사과', text: '아침에 딴 사과입니다', origin: '경북 청송', mode: '판매자 직접 발송', options: [['3kg', 24000], ['5kg', 38000]], photo: 'apple.png' });
    await ui.login('admin', '운영자'); await ui.menu('상품 요청 검토'); await review('햇살 사과');
    return { reasonShownToSeller: visible, revisions: rows('SELECT title,status,origin_label FROM product_revisions ORDER BY proposed_at') };
  },
  'R3d stock rises only after approval': async () => {
    const ask = async (who, list) => { await ui.login(who, '판매자'); await ui.menu('상품 초안 등록'); for (const [name, count] of list) { await ui.fill('직접 입력할 수량', count, { within: name }); await ui.press('수량 적용', { within: name }); await ui.says('재고 증가를 관리자에게 요청했습니다'); await ui.go('/account/seller/products'); } };
    await ask('sellera', [['햇살 사과 · 3kg', 20], ['햇살 사과 · 5kg', 10], ['묵은지 · 1kg', 30]]); await ask('sellerb', [['들녘 쌀 · 10kg', 15]]);
    assert.equal(sql('SELECT sum(sellable_quantity) FROM inventory_levels'), '0');
    await ui.login('admin', '운영자'); await ui.menu('상품 요청 검토');
    for (let i = 4; i > 0; i -= 1) { await ui.press('증가 승인'); await ui.page.waitForFunction((n) => [...document.querySelectorAll('button')].filter((b) => b.innerText === '증가 승인').length === n, i - 1, { timeout: 30000 }); }
    return rows('SELECT on_hand_quantity,sellable_quantity FROM inventory_levels ORDER BY 1');
  },
});
