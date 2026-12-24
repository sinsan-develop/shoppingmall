// R7·R8: 출고 전 일부 취소와 모의 환불, 포장·지연·출고·운송장·관리자 정정
import assert from 'node:assert/strict';
import { open, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
const status = (title) => sql(`SELECT f.status FROM shipment_fulfillments f JOIN shipment_order_lines l ON l.shipment_order_id=f.shipment_order_id JOIN shipment_orders s ON s.id=f.shipment_order_id JOIN checkout_orders o ON o.id=s.checkout_order_id WHERE l.product_name='${title}' ORDER BY o.created_at LIMIT 1`);
/** 목록에서 그 글자(금액이나 발송 번호)가 상세에 나오는 발송 주문을 연다. 목록에는 상품명이 없어 하나씩 눌러 본다. */
const openShipment = async (mark) => {
  await ui.page.waitForFunction(() => document.querySelectorAll('.fulfillment-list-button').length > 0, null, { timeout: 45000 });
  const total = await ui.page.evaluate(() => document.querySelectorAll('.fulfillment-list-button').length);
  for (let i = total - 1; i >= 0; i -= 1) {
    await ui.page.waitForFunction((n) => { const node = document.querySelectorAll('.fulfillment-list-button')[n]; return node && !node.disabled; }, i);
    await ui.page.evaluate((n) => document.querySelectorAll('.fulfillment-list-button')[n].click(), i);
    await ui.page.waitForFunction((n) => { const node = document.querySelectorAll('.fulfillment-list-button')[n]; return node?.getAttribute('aria-pressed') === 'true' && !node.disabled && document.querySelector('.fulfillment-lines'); }, i);
    if (await ui.page.evaluate((name) => document.querySelector('.fulfillment-detail-card').innerText.includes(name), mark)) return;
  }
  throw new Error(`no shipment with ${mark}`);
};
await run('r7', ui, {
  'R7a customer asks to cancel one of two apples': async () => {
    await ui.login('customer', '구매자'); await ui.go('/cart'); await ui.says('이전 결제완료 주문'); await ui.says('101,500원');
    await ui.page.waitForFunction(() => [...document.querySelectorAll('button')].some((node) => node.innerText.includes('101,500원') && !node.disabled), null, { timeout: 30000 });
    await ui.page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.innerText.includes('101,500원')).click());
    await ui.says('출고 전 취소·환불'); await ui.says('취소 가능 2개');
    await ui.fill('취소 수량', 1, { within: '햇살 사과' }); await ui.fill('상세 사유', '한 상자만 필요합니다', { within: '햇살 사과' }); await ui.press('환불 요청', { within: '햇살 사과' });
    await ui.page.waitForFunction(() => document.body.innerText.includes('햇살 사과 3kg 1개'), null, { timeout: 30000 }); await ui.shot('r7-request'); return rows('SELECT status,total_refund_won FROM refund_cases');
  },
  'R7b admin approves; money, stock and ledger agree': async () => {
    await ui.login('admin', '운영자'); await ui.menu('취소·환불 관리'); await ui.says('요청 목록'); await ui.says('발송 '); await ui.page.evaluate(() => document.querySelector('.refund-case-button').click());
    await ui.says('요청 사유 한 상자만 필요합니다'); await ui.fill('출고 전 미발송 확인', true); await ui.fill('햇살 사과 3kg', '보유재고만 복원'); await ui.fill('승인 사유', '미발송 확인'); await ui.shot('r7-review');
    await ui.press('승인·모의 환불 실행'); await ui.says('환불 승인과 모의 환불 결과를 반영했습니다'); await ui.shot('r7-refunded');
    const [refund] = rows('SELECT status,goods_refund_won,shipping_refund_won,total_refund_won FROM refund_cases'); assert.equal(refund.status, 'REFUNDED'); assert.equal(refund.shipping_refund_won, 0); assert.equal(refund.goods_refund_won, (48000 - 1010) / 2);
    return { refund, stock: rows("SELECT on_hand_quantity,sellable_quantity FROM inventory_levels i JOIN product_options o ON o.id=i.option_id WHERE o.name='3kg'"), ledger: rows("SELECT kind,amount_won FROM settlement_events WHERE source_event_kind<>'payment'") };
  },
  'R8a seller packs, delays, resumes, ships': async () => {
    await ui.login('sellera', '판매자'); await ui.menu('주문·출고 관리'); await openShipment('49,990원'); assert.match(await ui.page.evaluate(() => document.querySelector('.fulfillment-lines').innerText), /1개/);
    if (status('햇살 사과') === 'READY') await ui.press('포장 시작'); await ui.says('PACKING · 버전'); await ui.fill('변경 잠정 예상일', new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 10)); await ui.fill('지연 사유', '포장재 부족'); await ui.fill('고객 안내', '사흘 안에 보내 드리겠습니다'); await ui.press('지연 등록'); await ui.says('DELAYED · 버전'); await ui.press('포장 재개'); await ui.says('PACKING · 버전');
    await ui.fill('택배사', '우체국택배'); await ui.fill('운송장', 'N0900001'); await ui.press('출고 처리'); await ui.says('운송장 N0900001'); await ui.shot('r8-seller'); assert.equal(status('햇살 사과'), 'SHIPPED');
  },
  'R8b joint shipping seller sends the other two': async () => {
    await ui.login('sellerb', '판매자'); await ui.menu('주문·출고 관리');
    for (const [title, number, won] of [['묵은지', 'N0900002', '14,747원'], ['들녘 쌀', 'N0900003', '36,763원']]) { await openShipment(won); await ui.press('포장 시작'); await ui.says('PACKING · 버전'); await ui.fill('운송장', number); await ui.press('출고 처리'); await ui.says(`운송장 ${number}`); assert.equal(status(title), 'SHIPPED'); }
  },
  'R8c admin corrects a tracking number and the customer sees it': async () => {
    await ui.login('admin', '운영자'); await ui.menu('출고 운영 관리'); await openShipment(sql('SELECT id FROM shipment_orders WHERE payable_won=14747')); await ui.fill('운송장', 'N0900022'); await ui.fill('정정 사유', '운송장 오기'); await ui.fill('고객 안내', '운송장 번호를 바로잡았습니다'); await ui.press('정정 저장'); await ui.says('출고 정정을 저장하고 최신 정보를 반영했습니다'); await ui.shot('r8-admin');
  },
  'R8d customer sees the corrected number': async () => {
    await ui.login('customer', '구매자'); await ui.menu('찜·재입고·배송지·주문·알림 설정'); await ui.says('101,500원');
    await ui.page.evaluate(() => [...document.querySelectorAll('button')].find((node) => node.innerText.includes('101,500원'))?.click());
    for (const text of ['N0900001', 'N0900022', 'N0900003', '사흘 안에 보내 드리겠습니다', '운송장 번호를 바로잡았습니다']) await ui.says(text, 20000);
    await ui.shot('r8-customer'); assert.equal(await ui.has('N0900002'), false);
  },
});
