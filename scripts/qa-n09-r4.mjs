// R4: 배송 정책, 공동출고 담당, 프로모션, 홈 전시
import assert from 'node:assert/strict';
import { open, rows, run } from './qa-n09-lib.mjs';
const { ui } = await open('N09 rehearsal');
const local = (hours) => new Date(Date.now() + (hours + 9) * 3600e3).toISOString().slice(0, 16);
await run('r4', ui, {
  'R4a shipping policies': async () => {
    await ui.login('admin', '운영자'); await ui.menu('배송 정책 관리'); await ui.fill('기본 배송비(원)', 3000); await ui.fill('무료배송 기준(할인 전 상품금액, 원)', 50000); await ui.fill('배송 불가 우편번호 구간', '63000-63099'); await ui.press('전역 정책 저장'); await ui.says('관리자 전역 정책과 적용 이력을 저장했습니다');
    await ui.login('sellerb', '판매자'); await ui.menu('배송 정책 변경 요청'); await ui.fill('기본 배송비(원)', 2500); await ui.fill('무료배송 기준(할인 전 상품금액, 원)', 80000); await ui.fill('출고 마감시간', '14:00'); await ui.press('변경 요청 보내기'); await ui.says('변경 요청을 등록했습니다');
    await ui.login('admin', '운영자'); await ui.menu('배송 정책 관리'); await ui.press('승인', { within: '들녘상회' }); await ui.says('승인된 판매자 정책을 반영했습니다'); await ui.shot('r4-shipping');
    return rows('SELECT policy FROM seller_shipping_policies');
  },
  'R4b joint shipping seller by the number on the catalog page': async () => {
    await ui.menu('분류·판매자 등록'); await ui.says('판매자 번호');
    const id = /들녘상회\s+판매자 번호 ([0-9a-f-]{36})/.exec(await ui.body())[1];
    await ui.menu('출고 운영 관리'); await ui.fill('공동출고 담당 판매자', id); await ui.fill('변경 사유', '공동출고 시작'); await ui.press('담당 판매자 저장'); await ui.says('현재 판매자 들녘상회');
  },
  'R4c promotion with a code': async () => {
    await ui.menu('프로모션 관리'); await ui.fill('이름', '햇곡 할인'); await ui.fill('혜택 종류', '상품 할인'); await ui.fill('적용 대상', '전체 상품');
    await ui.fill('시작 시각', local(-1)); await ui.fill('종료 시각', local(72)); await ui.fill('최소 적격 상품금액 · 원', 10000); await ui.fill('할인 방식', '정액 · 원'); await ui.fill('혜택 금액 · 원', 2000);
    await ui.fill('공용 코드 · 선택', 'HARVEST09'); await ui.fill('전체 사용 한도 · 횟수', 10); await ui.fill('고객별 사용 한도 · 횟수', 3); await ui.press('프로모션 등록'); await ui.says('프로모션을 등록했습니다'); await ui.shot('r4-promotion');
    return rows('SELECT * FROM promotion_versions');
  },
  'R4d home display is public only after publishing': async () => {
    await ui.menu('홈 전시 관리'); await ui.press('메뉴 추가'); await ui.fill('이름', '과일'); await ui.fill('연결 대상', '상품 분류 · 과일');
    await ui.press('기획전 추가'); await ui.fill('제목', '올해 햇곡'); await ui.fill('설명', '갓 거둔 곡식'); await ui.fill('시작 · 한국시간', local(-1)); await ui.fill('종료 · 한국시간', local(72));
    await ui.fill('상품 추가', '들녘 쌀 · 들녘상회', { within: '기획전 1' }); await ui.fill('대표 상품', '들녘 쌀');
    await ui.fill('상품 추가', '햇살 사과 · 햇살농원', { within: '모든 고객에게 동일한 순서' });
    await ui.press('편집본 저장'); await ui.says('편집본을 저장했습니다'); await ui.press('미리보기'); await ui.says('미리보기 결과');
    assert.equal(rows('SELECT 1 FROM home_content_publications').length, 0); await ui.press('고객 화면에 공개'); await ui.says('공개하고 고객 화면을 다시 확인했습니다');
    await ui.logout(); await ui.go('/'); await ui.says('올해 햇곡'); await ui.says('햇살 사과'); await ui.shot('r4-home');
  },
});
