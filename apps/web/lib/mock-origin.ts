/** 모의 로그인·결제 창은 정해진 주소에서만 결과를 주고받는다. */
export function mockOriginNotice(current: string, required: string): string {
  return current === required ? '' : `이 주소에서는 사용할 수 없습니다. ${required} 주소로 열어 주세요`;
}
