// R9: 문의와 답변 공개, 구매확정, 사진 리뷰, 클레임 접수·답변·승인 환불
import assert from 'node:assert/strict';
import { open, people, root, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
const question = '사과는 언제 수확했나요?', answer = '이번 주에 수확했습니다';
const productId = (title) => sql(`SELECT product_id FROM shipment_order_lines WHERE product_name='${title}' LIMIT 1`);
/** 로그인하지 않은 손님이 보는 상품 화면 */
const asGuest = async (title) => { await ui.logout(); await ui.go(`/products/${productId(title)}`); await ui.says('구매 확인 리뷰'); await ui.page.waitForFunction(() => !document.body.innerText.includes('불러오고 있습니다'), null, { timeout: 20000 }); await new Promise((r) => { setTimeout(r, 2500); }); return (await ui.body()).replace(/\s+/g, ' '); };
const firstOrder = async () => { await ui.menu('찜·재입고·배송지·주문·알림 설정'); await ui.press('묵은지…', { within: '101,500원' }); await ui.says('N0900001'); };
const riceSeller = Object.keys(people).find((who) => people[who].email === sql("SELECT i.identifier FROM account_identities i JOIN account_roles r ON r.account_id=i.account_id JOIN shipment_order_lines l ON l.seller_id=r.seller_id WHERE l.product_name='들녘 쌀' LIMIT 1"));
await run('r9', ui, {
  'R9a customer asks, seller answers, still private': async () => {
    await ui.login('customer', '구매자'); await ui.go(`/products/${productId('햇살 사과')}`); await ui.fill('햇살 사과 문의 내용', question); await ui.press('문의 등록'); await ui.page.waitForFunction(() => [...document.querySelectorAll('[role=status]')].some((node) => /접수/.test(node.innerText)), null, { timeout: 30000 }); const notice = await ui.page.evaluate(() => [...document.querySelectorAll('[role=status]')].map((node) => node.innerText).join('|')); assert.equal(sql('SELECT count(*) FROM support_questions'), '1', notice);
    await ui.login('sellera', '판매자'); await ui.menu('상품 문의 답변'); await ui.press(`${question}…`); await ui.fill('추가 답변', answer); await ui.press('답변 등록'); await ui.says('답변을 저장했습니다');
    const seen = await asGuest('햇살 사과'); assert.equal(seen.includes(answer), false); assert.equal(seen.includes(question), false); return rows('SELECT status FROM support_questions');
  },
  'R9b admin publishes the answer': async () => {
    await ui.login('admin', '운영자'); await ui.menu('상품 문의 공개'); await ui.press(`${question}…`); await ui.press('이 답변 공개'); await ui.says('상품 Q&A에 공개했습니다');
    const seen = await asGuest('햇살 사과'); assert.ok(seen.includes(answer) && seen.includes(question)); await ui.shot('r9-question');
  },
  'R9c purchase confirmation opens the review form': async () => {
    await ui.login('customer', '구매자'); await firstOrder(); assert.equal(await ui.has('리뷰 저장'), false);
    await ui.press('구매확정', { within: '햇살 사과 · 3kg' }); await ui.says('구매확정을 기록했습니다'); await ui.fill('평점', '5점', { within: '햇살 사과 · 3kg' }); await ui.fill('리뷰 내용', '달고 단단합니다', { within: '햇살 사과 · 3kg' }); await ui.press('리뷰 저장', { within: '햇살 사과 · 3kg' }); await ui.says('리뷰를 저장했습니다');
    await ui.fill('리뷰 사진 추가(최대 5장, 파일당 5MiB)', `${root}/review.png`); await ui.press('리뷰 사진 등록'); await ui.says('리뷰 사진을 등록했습니다'); await ui.shot('r9-review');
    assert.equal((await asGuest('햇살 사과')).includes('달고 단단합니다'), false); return rows('SELECT (SELECT count(*) FROM support_purchase_confirmations) c,(SELECT status FROM support_reviews) s,(SELECT count(*) FROM support_review_images) i');
  },
  'R9d admin approves the review with its photo': async () => {
    await ui.login('admin', '운영자'); await ui.menu('리뷰 신고·공개'); await ui.press('5점 · 달고 단단합니다…'); await ui.press('승인·이미지 검사'); await ui.page.waitForFunction(() => !document.body.innerText.includes('승인·이미지 검사'), null, { timeout: 60000 });
    assert.ok((await asGuest('햇살 사과')).includes('달고 단단합니다')); await ui.page.waitForFunction(() => [...document.images].some((node) => node.alt.startsWith('구매 리뷰 사진') && node.naturalWidth > 0), null, { timeout: 20000 }); await ui.shot('r9-review-public'); return rows('SELECT scan_status FROM support_review_images');
  },
  'R9e customer files a claim with evidence': async () => {
    await ui.login('customer', '구매자'); await firstOrder(); const area = '묵은지 · 1kg 결제 후 출고된';
    if (sql('SELECT count(*) FROM support_claims') === '0') { await ui.fill('사유', '훼손', { within: area }); await ui.fill('상세 사유', '용기가 깨져 왔습니다', { within: area }); await ui.press('클레임 접수', { within: area }); await ui.says('클레임을 접수했습니다'); }
    await ui.press('클레임 · …'); await ui.fill('증빙 사진 추가(최대 5장, 파일당 5MiB)', `${root}/review.png`); await ui.press('비공개 증빙 등록'); await ui.says('비공개 증빙을 등록했습니다'); await ui.shot('r9-claim'); return rows('SELECT kind,reason_code,quantity,status,goods_refund_won FROM support_claims');
  },
  'R9f admin approves the refund': async () => {
    await ui.login('admin', '운영자'); await ui.menu('고객지원 클레임'); await ui.press('클레임 · …'); await ui.fill('승인 사유', '파손 확인'); await ui.press('승인·모의 환불 실행'); await ui.page.waitForFunction(() => document.body.innerText.includes('모의 환불 결과를 반영했습니다'), null, { timeout: 30000 }); await ui.shot('r9-claim-refund');
    const [claim] = rows('SELECT status,goods_refund_won FROM support_claims'); assert.deepEqual(claim, { status: 'REFUNDED', goods_refund_won: 11747 }); return { claim, ledger: rows("SELECT kind,amount_won,source_event_kind FROM settlement_events WHERE source_event_kind<>'payment'") };
  },
  'R9g customer sees the claim refund': async () => { await ui.login('customer', '구매자'); await ui.menu('찜·재입고·배송지·주문·알림 설정'); await ui.press('클레임 · …'); await ui.says('환불 금액 11,747원'); await ui.shot('r9-customer'); },
  'R9h second claim: customer files': async () => {
    await ui.login('customer', '구매자'); await firstOrder(); const area = '들녘 쌀 · 10kg 결제 후 출고된';
    await ui.fill('상세 사유', '쌀알이 부서졌습니다', { within: area }); await ui.press('클레임 접수', { within: area }); await ui.says('클레임을 접수했습니다');
  },
  'R9i seller replies': async () => {
    await ui.login(riceSeller, '판매자'); await ui.menu('상품 문의 답변'); await ui.press('클레임 · 품질 · …'); await ui.fill('추가 답변', '정상 범위입니다'); await ui.press('답변 등록'); await ui.page.waitForFunction(() => document.body.innerText.includes('판매자 답변 등록'), null, { timeout: 40000 }); await ui.shot('r9-seller-reply');
    return rows('SELECT status FROM support_claims ORDER BY created_at');
  },
  'R9j admin rejects, customer sees why': async () => {
    await ui.login('admin', '운영자'); await ui.menu('고객지원 클레임'); await ui.press('클레임 · 판매자 답변…'); await ui.fill('반려 사유', '사진 근거가 없습니다'); await ui.press('반려'); await ui.says('클레임을 반려했습니다');
    await ui.login('customer', '구매자'); await ui.menu('찜·재입고·배송지·주문·알림 설정'); await ui.press('클레임 · 품질 · …'); await ui.says('정상 범위입니다'); await ui.says('사진 근거가 없습니다'); await ui.shot('r9-rejected'); return rows('SELECT status,goods_refund_won FROM support_claims ORDER BY created_at');
  },
});
