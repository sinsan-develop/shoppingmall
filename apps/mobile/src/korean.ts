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
export const maskedPhone = (value: string) => {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***';
};
