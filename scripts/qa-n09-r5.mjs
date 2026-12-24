// R5: 고객이 웹에서 가입하고 찾아서 주문·결제한다
import assert from 'node:assert/strict';
import { open, rows, run, sql } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
export const buy = async (title, option, quantity) => {
  await ui.go('/products'); await ui.press(`${title}…`, { within: title }); await ui.says('옵션과 가격'); await ui.fill(`${option} 수량`, quantity);
  await ui.press('장바구니에 담기', { within: `${option} 수량` }); await ui.page.waitForFunction((name) => location.pathname === '/cart' && document.body.innerText.includes(name) && document.body.innerText.includes('발송별 금액'), title, { timeout: 45000 });
};
await run('r5', ui, {
  'R5a sign-up, address, search, favorite': async () => {
    await ui.signup('customer'); await ui.signup('other');
    for (const [who, name] of [['other', '이서준'], ['customer', '김하늘']]) {
      await ui.login(who, '구매자'); await ui.menu('찜·재입고·배송지·주문·알림 설정'); await ui.fill('배송지 이름', '집'); await ui.fill('받는 분', name); await ui.fill('연락처', '010-0000-0009'); await ui.fill('우편번호', '04524'); await ui.fill('기본 주소', '서울 중구 시험로 9'); await ui.fill('상세 주소', '101호');
      await ui.fill('기본 배송지로 설정', true); await ui.press('배송지 저장'); await ui.says('배송지를 저장했습니다');
    }
    await ui.go('/products'); await ui.shot('r5-products'); console.log((await ui.body()).slice(0, 700));
  },
  'R5b favorite and cart of three shipments': async () => {
    await ui.go('/products'); await ui.press('햇살 사과…', { within: '햇살 사과' }); await ui.press('햇살 사과 찜하기'); await ui.says('변경 내용을 저장했습니다'); if (!sql('SELECT count(*) FROM customer_cart_items').startsWith('1')) await buy('햇살 사과', '3kg', 2); await buy('들녘 쌀', '10kg', 1); await buy('묵은지', '1kg', 1);
    await ui.says('묵은지'); await ui.shot('r5-cart'); return (await ui.body()).match(/발송별 금액[\s\S]{0,420}/)[0].replace(/\s+/g, ' ');
  },
  'R5c coupon code, reservation, order': async () => {
    await ui.go('/cart'); await ui.says('발송별 금액');
    if (!sql("SELECT count(*) FROM checkout_reservations WHERE status='ACTIVE' AND expires_at>now()").startsWith('1')) await ui.press('결제 준비 · 15분 재고 예약');
    await ui.says('쿠폰 적용 견적'); await ui.fill('상품 할인 코드', 'HARVEST09'); await ui.press('견적 다시 확인'); await ui.says('예상 결제금액'); const quoted = /예상 결제금액 ([\d,]+)원/.exec((await ui.body()).replace(/\s+/g, ' '))[1];
    await ui.fill('받는 분 배송지', '집 (기본) · 김하늘'); await ui.press('결제대기 주문 생성'); await ui.says('서버 확정 금액');
    const shown = /서버 확정 금액 ([\d,]+)원/.exec((await ui.body()).replace(/\s+/g, ' '))[1]; const [order] = rows('SELECT id,status,payable_won FROM checkout_orders ORDER BY created_at DESC LIMIT 1');
    assert.equal(shown, quoted); assert.equal(order.payable_won.toLocaleString('ko-KR'), shown); await ui.shot('r5-order'); return { shown, order };
  },
  'R5d declined, then approved': async () => {
    await ui.go('/cart'); await ui.fill('시험 결과', '거절'); await ui.press('모의 결제 거절 시험'); await ui.says('DECLINED'); assert.equal(sql('SELECT status FROM checkout_orders'), 'PENDING_PAYMENT'); await ui.shot('r5-declined');
    await ui.fill('시험 결과', '승인'); await ui.press('모의 결제 승인 시험'); await ui.says('결제 확인 완료'); await ui.shot('r5-paid');
    return { order: rows('SELECT status,payable_won FROM checkout_orders'), attempts: rows('SELECT status,requested_won FROM payment_attempts ORDER BY created_at'), stock: rows('SELECT o.name,i.on_hand_quantity,i.sellable_quantity FROM inventory_levels i JOIN product_options o ON o.id=i.option_id ORDER BY 1'), shipments: rows('SELECT * FROM shipment_orders').map(({ id, shipping_mode, payable_won, goods_won, shipping_won }) => ({ id, shipping_mode, payable_won, goods_won, shipping_won })), ledger: rows('SELECT kind,sum(amount_won) FROM settlement_events GROUP BY 1 ORDER BY 1') };
  },
});
