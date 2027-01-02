const approvalReasons: Record<string, string> = {
  'Removed option has stock': '재고가 남은 옵션을 뺀 수정안은 승인할 수 없습니다. 판매자가 그 옵션의 재고를 0으로 바꾼 뒤 다시 승인해 주세요',
  'Active product reservation': '고객이 이 상품을 예약 중이라 지금은 승인할 수 없습니다. 예약이 끝난 뒤 다시 승인해 주세요',
  'Image file missing': '심사할 사진 파일을 찾을 수 없어 승인하지 못했습니다. 반려하고 판매자에게 사진을 다시 올려 달라고 알려 주세요',
};
const cancelReasons: Record<string, string> = {
  'Pending order exists': '결제를 기다리는 주문이 있어 예약을 취소할 수 없습니다. 결제 시간이 지나면 주문과 예약이 함께 끝납니다',
  'Reservation already ended': '이미 끝난 예약입니다. 입력한 사유는 저장되지 않았습니다',
};

export function approvalFailure(status: number, reason?: string): string {
  if (status === 503) return '사진 검사 서비스를 사용할 수 없어 공개하지 않았습니다';
  return approvalReasons[reason ?? ''] ?? '상품을 승인하지 못했습니다. 사진·옵션과 요청 상태를 확인해 주세요';
}

export function cancelFailure(status: number, reason?: string): string {
  if (status === 404) return '예약 번호를 찾지 못했습니다. 다시 확인해 주세요';
  return cancelReasons[reason ?? ''] ?? '예약을 취소하지 못했습니다. 만료 여부와 사유를 확인해 주세요';
}
