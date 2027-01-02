import { customerLoginText } from '../../lib/customer-login-text';

export type PromotionRule = { kind: 'goods_discount' | 'shipping_support'; scope: 'all' | 'sellers' | 'options';
  amountKind: 'fixed' | 'percent'; amountValue: number; maxDiscountWon: number | null;
  minimumEligibleGoodsWon: number; startAt: string; endAt: string };
type ShipmentLike = { key: string; shippingMode: string; lines: { optionId: string }[] };
type Refusal = { reason?: string; shipmentKey?: string | null; minimumWon?: number };

const won = (value: number) => `${value.toLocaleString('ko-KR')}원`;
const codeLimited = '틀린 쿠폰 코드를 여러 번 입력해 잠시 막혔습니다. 15분 뒤 다시 시도해 주세요';

/** 장바구니의 모든 영역이 같은 발송을 같은 이름으로 부른다. */
export function shipmentLabels(shipments: readonly ShipmentLike[], titles: ReadonlyMap<string, string>): Map<string, string> {
  let direct = 0;
  return new Map(shipments.map(({ key, shippingMode, lines }) => {
    const name = shippingMode === 'owool_fulfillment' ? '어울몰 모아 발송' : `판매자 직접 발송 ${direct += 1}`;
    const goods = lines.map(({ optionId }) => titles.get(optionId)).filter(Boolean).join('·');
    return [key, goods ? `${name} · ${goods}` : name] as const;
  }));
}

export function couponTerms(rule: PromotionRule): string {
  const cap = rule.maxDiscountWon;
  const fixed = won(Math.min(rule.amountValue, cap ?? rule.amountValue));
  const amount = rule.kind === 'shipping_support' ? `배송비 최대 ${fixed} 지원` :
    rule.amountKind === 'percent' ? `${rule.amountValue / 100}% 할인${cap === null ? '' : `(최대 ${won(cap)})`}` :
      `${fixed} 할인`;
  const end = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', month: 'numeric',
    day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(rule.endAt))
    .map(({ type, value }) => [type, value]));
  return [amount, rule.scope === 'all' ? '' : '대상 상품 한정',
    rule.minimumEligibleGoodsWon > 0 ? `${won(rule.minimumEligibleGoodsWon)} 이상` : '',
    `${end.month}. ${end.day}. ${end.hour}:${end.minute}까지`].filter(Boolean).join(' · ');
}

const reasons: Record<string, string> = {
  stopped: '운영자가 중지한 쿠폰입니다', not_started: '아직 사용 기간이 아닙니다', ended: '사용 기간이 끝났습니다',
  used: '사용할 수 있는 횟수를 넘었습니다', sold_out: '준비된 수량이 모두 사용됐습니다', not_eligible: '쿠폰 대상 상품이 없습니다',
};

export function quoteFailure(status: number, refusal: Refusal | undefined, labels: ReadonlyMap<string, string>): string {
  if (status === 401 || status === 403) return customerLoginText;
  if (status === 404) return '없는 코드이거나 이 칸에 쓸 수 없는 쿠폰입니다. 목록과 코드를 확인해 주세요';
  if (status === 429) return codeLimited;
  if (status !== 409) return '쿠폰 견적을 확인하지 못했습니다. 다시 눌러 주세요';
  const { reason = '', shipmentKey, minimumWon } = refusal ?? {};
  if (reason === 'reservation') return '재고 예약이 끝났습니다. 예약 상태를 다시 확인해 주세요';
  if (reason === 'product') return '상품 판매 상태가 바뀌었습니다. 장바구니를 다시 확인해 주세요';
  const why = reason === 'minimum' && minimumWon ? `대상 상품을 ${won(minimumWon)} 이상 담아야 합니다` : reasons[reason];
  if (!why) return '예약이나 쿠폰 상태가 바뀌었습니다. 다시 확인해 주세요';
  return `${shipmentKey ? `${labels.get(shipmentKey) ?? '선택한 발송'} 배송비 지원` : '상품 할인 쿠폰'}: ${why}`;
}

/** 연결이 끊기면 브라우저의 영어 오류 대신 안내 문구를 보여 준다. */
export function readable(error: unknown, fallback: string): string {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : fallback;
}

class OrderRefused extends Error {}
/** 서버가 주문을 만들지 않았다고 분명히 답한 경우. 결과를 모르는 실패와 구분한다. */
export const orderRefused = (error: unknown): boolean => error instanceof OrderRefused;

export function orderRefusal(status: number, reason?: string): Error | undefined {
  if (status === 409 && reason === 'Shipping unavailable')
    return new OrderRefused('이 배송지는 배송할 수 없는 지역입니다. 다른 배송지를 골라 주세요');
  const message = ({ 404: '배송지 또는 쿠폰을 다시 확인해 주세요', 429: codeLimited,
    409: '예약·가격·재고·혜택이 변경됐습니다. 견적을 다시 확인해 주세요' } as Record<number, string>)[status];
  return message ? new OrderRefused(message) : undefined;
}
