export type FulfillmentSaveDisposition = 'reload' | 'unauthorized' | 'error';

const trackingUrls: Readonly<Record<string, string>> = {
  cj_logistics: 'https://www.cjlogistics.com/ko/tool/parcel/tracking',
  korea_post: 'https://www.koreapost.go.kr/kpost/subIndex/138.do',
  hanjin: 'https://hanjin.com/kor/CMS/DeliveryMgr/WaybillSch.do?mCode=MN038',
  lotte: 'https://lotteglogis.com/home/reservation/tracking/index',
};

const carrierLabels: Readonly<Record<string, string>> = {
  cj_logistics: 'CJ대한통운', korea_post: '우체국택배', hanjin: '한진택배', lotte: '롯데택배', other: '기타',
};

export function fulfillmentSaveDisposition(status: number): FulfillmentSaveDisposition {
  if ((status >= 200 && status < 300) || status === 409) return 'reload';
  if (status === 401 || status === 403) return 'unauthorized';
  return 'error';
}

export function appendUniqueFulfillments<T extends { shipmentOrderId: string }>(
  current: readonly T[], incoming: readonly T[],
): T[] {
  const byId = new Map(current.map((item) => [item.shipmentOrderId, item]));
  for (const item of incoming) byId.set(item.shipmentOrderId, item);
  return [...byId.values()];
}

export function shouldReleaseFulfillmentKey(
  disposition: FulfillmentSaveDisposition, authoritativeReloadSucceeded: boolean,
  responseStatus?: number,
): boolean {
  if (disposition === 'reload') return authoritativeReloadSucceeded;
  return responseStatus !== undefined && responseStatus >= 400 && responseStatus < 500;
}

export function fulfillmentFailureMessage(status?: number): string {
  if (status !== undefined && status >= 400 && status < 500) {
    return '출고 정보를 저장하지 못했습니다. 입력값을 확인해 주세요';
  }
  return '처리 결과를 확인할 수 없습니다. 같은 내용으로 다시 시도해 주세요';
}

export async function fulfillmentConflictMessage(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { reason?: string } | null;
  return body?.reason === 'Refund in progress'
    ? '환불이 진행 중이거나 확인이 필요해 출고할 수 없습니다. 환불 처리가 끝난 뒤 다시 시도해 주세요'
    : '다른 처리로 상태가 변경되어 최신 정보를 다시 불러왔습니다';
}

export function createLatestRequestGuard() {
  let latest = 0;
  return {
    begin() { latest += 1; return latest; },
    isLatest(request: number) { return request === latest; },
  };
}

export function createFulfillmentRequestCoordinator(onBusy: (busy: boolean) => void) {
  const latest = new Map<string, number>();
  let pending = 0;
  let reportedBusy = false;
  const reportBusy = () => {
    const busy = pending > 0;
    if (busy !== reportedBusy) {
      reportedBusy = busy;
      onBusy(busy);
    }
  };
  return {
    begin(lane: string) {
      const token = (latest.get(lane) ?? 0) + 1;
      latest.set(lane, token);
      pending += 1;
      reportBusy();
      return token;
    },
    isLatest(lane: string, token: number) { return latest.get(lane) === token; },
    invalidate(lane: string) { latest.set(lane, (latest.get(lane) ?? 0) + 1); },
    finish() {
      if (pending > 0) pending -= 1;
      reportBusy();
    },
    pendingCount() { return pending; },
  };
}

export function carrierLabel(code: string | null | undefined): string {
  return code ? carrierLabels[code] ?? code : '';
}

export function carrierTrackingUrl(code: string | null | undefined): string | null {
  return code ? trackingUrls[code] ?? null : null;
}
