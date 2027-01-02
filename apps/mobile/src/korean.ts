export const koreaTime = (iso: string) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

const named = (names: Record<string, string>) => (value: string) => names[value] ?? value;
const claimStatuses = { REQUESTED: '접수됨', SELLER_REPLIED: '판매자 답변', APPROVED: '승인', REJECTED: '반려',
  REFUND_PROCESSING: '환불 처리 중', REFUNDED: '환불 완료', REVIEW_REQUIRED: '검토 필요' };
export const claimStatusName = named(claimStatuses);
export const claimActionName = named({ ...claimStatuses, EVIDENCE_ADDED: '증빙 추가' });
export const claimKindName = named({ CLAIM: '일반 클레임', RETURN: '반품', EXCHANGE: '교환' });
export const claimReasonName = named({ quality_issue: '품질 문제', damaged: '파손', wrong_delivery: '오배송',
  change_of_mind: '단순 변심', other: '기타' });
export const reservationStatusName = named({ ACTIVE: '예약 중', RELEASED: '예약 해제됨', EXPIRED: '예약 시간 만료',
  CANCELLED: '예약 취소됨', CONSUMED: '주문으로 전환됨' });
export const paymentStatusName = named({ PENDING: '확인 중', APPROVED: '승인', DECLINED: '거절', REVIEW_REQUIRED: '운영자 확인 필요' });
export const questionStatusName = named({ OPEN: '답변 대기', ANSWERED: '답변 완료', PUBLISHED: '답변 완료', HIDDEN: '비공개 처리' });
export const authorName = named({ customer: '고객', seller: '판매자', admin: '관리자', system: '시스템' });
export const reviewStatusName = named({ PENDING: '검토 대기', APPROVED: '공개됨', HIDDEN: '숨김' });
export const scanStatusName = (value: string) => value === 'PASS' ? '확인됨' : '확인 대기';
/** 서버가 알려 준 거절 까닭. 모르는 까닭은 undefined로 두고 기존 안내를 쓴다. */
export const refusalText = (reason?: string) => reason === undefined ? undefined : ({
  'Pending order exists': '결제를 기다리는 주문이 있어 예약을 해제할 수 없습니다. 장바구니를 다시 열어 결제를 마치거나, 결제 시간이 끝난 뒤 다시 시도해 주세요.',
  'Active reservation exists': '이미 예약한 재고가 있습니다. 장바구니에서 예약을 해제하거나 결제를 마친 뒤 다시 시도해 주세요.',
  'Shipping unavailable': '선택한 배송지로는 배송할 수 없습니다. 다른 배송지를 선택해 주세요.',
  'Reservation cancelled': '예약이 취소되어 이 주문은 결제할 수 없습니다. 장바구니를 다시 확인해 주세요.',
  'Shipment already shipped': '이미 출고된 발송이라 취소할 수 없습니다. 주문을 다시 조회한 뒤 클레임으로 접수해 주세요.',
} as Record<string, string>)[reason];
const couponReasons: Record<string, string> = { stopped: '운영자가 중지한 쿠폰입니다.', not_started: '아직 사용 기간이 아닙니다.',
  ended: '사용 기간이 끝났습니다.', used: '사용할 수 있는 횟수를 넘었습니다.', sold_out: '준비된 수량이 모두 사용됐습니다.',
  not_eligible: '쿠폰 대상 상품이 없습니다.' };
/** 쿠폰을 쓸 수 없는 까닭. 모르는 까닭은 undefined로 둔다. */
export function couponRefusal(status: number | undefined, detail: { reason?: string; shipmentKey?: string | null; minimumWon?: number } = {},
  bundle: (key: string) => string): string | undefined {
  if (status === 404) return '없는 코드이거나 이 칸에 쓸 수 없는 쿠폰입니다. 쿠폰과 코드를 확인해 주세요.';
  if (status === 429) return '틀린 쿠폰 코드를 여러 번 입력해 잠시 막혔습니다. 15분 뒤 다시 시도해 주세요.';
  if (status !== 409) return undefined;
  const { reason = '', shipmentKey, minimumWon } = detail;
  if (reason === 'reservation') return '재고 예약이 끝났습니다. 장바구니를 다시 눌러 주세요.';
  if (reason === 'product') return '상품 판매 상태가 바뀌었습니다. 장바구니를 다시 확인해 주세요.';
  const why = reason === 'minimum' && minimumWon ? `대상 상품을 ${minimumWon.toLocaleString('ko-KR')}원 이상 담아야 합니다.` : couponReasons[reason];
  return why && `${shipmentKey ? `${bundle(shipmentKey)} 배송 지원` : '상품 할인 쿠폰'}: ${why}`;
}
export const maskedPhone = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***';
};
