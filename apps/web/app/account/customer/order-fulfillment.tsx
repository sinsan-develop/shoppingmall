import { carrierTrackingUrl } from '../fulfillment-ui';

type CustomerFulfillment = {
  status: string;
  expectedShipDate: string | null;
  delayedReason: string | null;
  customerMessage: string | null;
  carrier: { code: string; displayName: string } | null;
  trackingNumber: string | null;
  packedAt: string | null;
  shippedAt: string | null;
  updatedAt: string;
  events: {
    action: string;
    status: string;
    expectedShipDate: string | null;
    customerMessage: string | null;
    occurredAt: string;
  }[];
};

export type CustomerShipmentWithFulfillment = {
  id: string;
  status?: string;
  fulfillment?: CustomerFulfillment | null;
};

const statusLabels: Readonly<Record<string, string>> = {
  READY: '출고 준비', PACKING: '포장 중', DELAYED: '출고 지연', SHIPPED: '출고 완료', CANCELLED: '취소됨',
};
const actionLabels: Readonly<Record<string, string>> = {
  PAYMENT_CONFIRMED: '결제 확인', START_PACKING: '포장 시작', REPORT_DELAY: '출고 지연 안내',
  RESUME_PACKING: '포장 재개', MARK_SHIPPED: '출고 처리', ADMIN_CORRECT: '배송 정보 정정', REFUND_CANCELLED: '취소 처리',
};
/** 출고했거나 취소된 뒤에는 예상일이 더 이상 의미가 없다. */
const awaitingShipment = (status: string) => status !== 'SHIPPED' && status !== 'CANCELLED';

export function formatSeoulTime(value: string): string {
  return new Date(value).toLocaleString('ko-KR',
    { timeZone: 'Asia/Seoul', dateStyle: 'medium', timeStyle: 'short' });
}

export function CustomerOrderFulfillmentView({ shipment }: {
  shipment: CustomerShipmentWithFulfillment;
}) {
  const fulfillment = shipment.fulfillment;
  if (!fulfillment || fulfillment.status === 'PAYMENT_PENDING') {
    return <section className="account-card profile-card fulfillment-customer-card">
      <h3>배송 진행</h3>
      <p>결제 확인 후 출고 정보가 표시됩니다</p>
    </section>;
  }
  const trackingUrl = carrierTrackingUrl(fulfillment.carrier?.code);
  return <section className="account-card profile-card fulfillment-customer-card"
    aria-labelledby={`fulfillment-${shipment.id}`}>
    <h3 id={`fulfillment-${shipment.id}`}>배송 진행</h3>
    <p><strong>{statusLabels[fulfillment.status] ?? '상태 확인 중'}</strong></p>
    {fulfillment.status === 'SHIPPED' && fulfillment.shippedAt ?
      <p>출고일 {formatSeoulTime(fulfillment.shippedAt)}</p> : null}
    {fulfillment.expectedShipDate && awaitingShipment(fulfillment.status) ? <p>잠정 예상일 {fulfillment.expectedShipDate}
      <span className="section-note"> · 휴무일 미반영</span></p> : null}
    {fulfillment.delayedReason ? <p>지연 사유: {fulfillment.delayedReason}</p> : null}
    {fulfillment.customerMessage ? <p>고객 안내: {fulfillment.customerMessage}</p> : null}
    {fulfillment.carrier ? <p>택배사: {fulfillment.carrier.displayName}</p> : null}
    {fulfillment.trackingNumber ? <p>운송장: <strong>{fulfillment.trackingNumber}</strong></p> : null}
    {trackingUrl ? <p><a className="secondary-button fulfillment-tracking-link" href={trackingUrl}
      target="_blank" rel="noopener noreferrer">공식 배송조회 페이지</a>
      <span className="section-note"> 운송장 직접 입력</span></p> : null}
    {fulfillment.events.length > 0 ? <div>
      <h4>배송 안내 이력</h4>
      <ol className="fulfillment-event-list">{fulfillment.events.map((event, index) =>
        <li key={`${event.occurredAt}-${event.action}-${index}`}>
          <strong>{actionLabels[event.action] ?? '배송 정보 변경'}</strong> · {formatSeoulTime(event.occurredAt)}
          {event.expectedShipDate && awaitingShipment(event.status) ? ` · 잠정 예상일 ${event.expectedShipDate}` : ''}
          {event.customerMessage ? <p>{event.customerMessage}</p> : null}
        </li>)}</ol>
    </div> : null}
  </section>;
}
