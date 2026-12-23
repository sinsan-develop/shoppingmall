import { useEffect, useRef, useState, type FormEvent } from 'react';
import { fetchPaidOrders, type PaidOrderPage } from '../../cart/paid-order-history';
import { createLatestRequestGuard } from '../fulfillment-ui';
import { maskedPhone } from './address-panel';
import { CustomerClaimLine } from './customer-claims';
import { CustomerOrderFulfillmentView, formatSeoulTime,
  type CustomerShipmentWithFulfillment } from './order-fulfillment';
import { CustomerSupportLine } from './support-line';

type Line = { productId: string; optionId: string; productName: string; optionName: string;
  quantity: number; remainingQuantity: number; claimAvailableQuantity: number };
export type CustomerOrder = { id: string; status: 'PENDING_PAYMENT' | 'EXPIRED' | 'PAID'; payableWon: number;
  expiresAt: string; paidAt?: string | null;
  address: { recipientName: string; phone: string; postalCode: string; line1: string; line2: string };
  shipments: ({ id: string; key: string; shippingMode: string; payableWon: number; lines: Line[] } &
    CustomerShipmentWithFulfillment)[] };

const orderStorageKey = 'owool-checkout-order-id';
const unreachable = '서버에 연결할 수 없습니다. 다시 시도해 주세요';

export function orderFailure(status: number): string {
  if (status === 400) return '주문 번호 형식이 올바르지 않습니다. 목록에서 선택하거나 번호를 다시 확인해 주세요';
  if (status === 401 || status === 403) return '로그인이 끝났습니다. 다시 로그인한 뒤 조회해 주세요';
  if (status === 404) return '본인 주문을 찾을 수 없습니다';
  return '주문 상태를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요';
}

export function CustomerOrderListView({ items, nextCursor, busy, message, selectedId, onSelect, onRefresh, onMore }:
PaidOrderPage & { busy: boolean; message: string; selectedId?: string;
  onSelect: (id: string) => void; onRefresh: () => void; onMore: () => void }) {
  return <div>
    <button type="button" className="secondary-button" disabled={busy} onClick={onRefresh}>주문 목록 새로고침</button>
    {busy && items.length === 0 ? <p role="status">주문 목록을 불러오는 중입니다</p> : null}
    {message ? <p role="alert">{message}</p> : null}
    {!busy && !message && items.length === 0 ? <p>결제를 마친 주문이 없습니다</p> : null}
    <ul className="refund-case-list" aria-label="결제를 마친 주문">{items.map((item) => <li key={item.id}>
      <button type="button" className="refund-case-button" aria-pressed={selectedId === item.id}
        onClick={() => onSelect(item.id)}>
        <strong>{[item.productSummary.productName || '주문 상품', item.productSummary.optionName].filter(Boolean).join(' · ')}
          {item.productSummary.lineCount > 1 ? ` 외 ${item.productSummary.lineCount - 1}개 품목` : ''}</strong>
        <span>{formatSeoulTime(item.createdAt)} 주문 · {item.payableWon.toLocaleString('ko-KR')}원</span>
      </button>
    </li>)}</ul>
    {nextCursor ? <button type="button" className="secondary-button" disabled={busy} onClick={onMore}>이전 주문 더 보기</button> : null}
  </div>;
}

export function CustomerOrderDetail({ order, onClaimCreated }: { order: CustomerOrder; onClaimCreated: () => void }) {
  const { address } = order;
  const cancelled = order.shipments.length > 0 &&
    order.shipments.every(({ fulfillment }) => fulfillment?.status === 'CANCELLED');
  const label = order.status === 'EXPIRED' ? '기한 만료' : order.status === 'PENDING_PAYMENT' ? '결제대기'
    : cancelled ? '전체 취소' : '결제 확인 완료';
  return <div>
    <p><strong>{label}</strong> · 주문 금액 {order.payableWon.toLocaleString('ko-KR')}원</p>
    {order.status === 'PAID' && order.paidAt ? <p>결제 확인 시각 {formatSeoulTime(order.paidAt)}</p> : null}
    {order.status === 'PENDING_PAYMENT' ? <p>결제는 아직 완료되지 않았습니다. 결제 기한 {formatSeoulTime(order.expiresAt)}</p> : null}
    {order.status === 'EXPIRED' ? <p>결제 기한이 지나 주문이 끝났습니다. 만료 시각 {formatSeoulTime(order.expiresAt)}</p> : null}
    <p>받는 분 {address.recipientName} · {maskedPhone(address.phone)}<br />
      배송지 {address.postalCode} {address.line1} {address.line2}</p>
    <p className="section-note">주문 번호 {order.id}</p>
    <ul className="customer-shipment-list">{order.shipments.map((shipment, index) => <li key={shipment.id}>
      <p><strong>발송 묶음 {index + 1}</strong> · {shipment.shippingMode === 'owool_fulfillment' ? '어울몰 발송' : '판매자 직접 발송'}
        {' '}· {shipment.payableWon.toLocaleString('ko-KR')}원</p>
      <ul className="fulfillment-lines">{shipment.lines.map((line) => <li key={line.optionId}>
        {line.productName} · {line.optionName} · {line.quantity}개
        {line.remainingQuantity < line.quantity
          ? ` (환불 ${line.quantity - line.remainingQuantity}개, 남은 수량 ${line.remainingQuantity}개)` : ''}
      </li>)}</ul>
      {order.status === 'EXPIRED' ? null : <CustomerOrderFulfillmentView shipment={shipment} />}
      {shipment.lines.map((line) => <div key={line.optionId}>
        <CustomerSupportLine orderId={order.id} shipmentOrderId={shipment.id}
          status={shipment.fulfillment?.status ?? ''} line={line} />
        <CustomerClaimLine orderId={order.id} shipmentOrderId={shipment.id}
          status={shipment.fulfillment?.status ?? ''} line={line} onCreated={onClaimCreated} />
      </div>)}
    </li>)}</ul>
  </div>;
}

export function CustomerOrderPanel({ apiOrigin, onClaimCreated }: { apiOrigin: string; onClaimCreated: () => void }) {
  const [page, setPage] = useState<PaidOrderPage>({ items: [], nextCursor: null });
  const [listBusy, setListBusy] = useState(true);
  const [listMessage, setListMessage] = useState('');
  const [orderId, setOrderId] = useState('');
  const [order, setOrder] = useState<CustomerOrder>();
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const requests = useRef(createLatestRequestGuard());
  const heading = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);

  async function loadList(cursor?: string, signal?: AbortSignal) {
    setListBusy(true); setListMessage('');
    try {
      const found = await fetchPaidOrders(apiOrigin, cursor, fetch, signal);
      if (signal?.aborted) return;
      setPage((prior) => ({ ...found, items: cursor ? [...prior.items, ...found.items] : found.items }));
    } catch (error) {
      if (signal?.aborted) return;
      // 연결 실패는 브라우저의 영문 오류 대신 우리 안내를 보여 준다
      setListMessage(error instanceof TypeError ? unreachable : error instanceof Error ? error.message : unreachable);
    } finally { if (!signal?.aborted) setListBusy(false); }
  }

  /** saved: 이 탭에 저장된 번호를 자동으로 여는 경우. 다른 고객의 번호면 조용히 지운다. */
  async function show(requestedId: string, saved = false) {
    const id = requestedId.trim();
    if (!id) return;
    const request = requests.current.begin();
    setOrder((current) => current?.id === id ? current : undefined);
    setMessage(''); setLoading(true);
    const fail = (text: string) => { focusDetail.current = false; setOrder(undefined); setMessage(text); };
    try {
      const response = await fetch(`${apiOrigin}/customer/checkout/orders/${encodeURIComponent(id)}`,
        { credentials: 'include', cache: 'no-store' });
      const found = response.ok ? await response.json() as CustomerOrder : undefined;
      if (!requests.current.isLatest(request)) return;
      if (found) {
        // 입력란은 건드리지 않는다. 늦게 온 응답이 입력 중인 번호를 바꾸게 된다
        setOrder(found);
        window.sessionStorage.setItem(orderStorageKey, found.id);
      } else if (saved && (response.status === 404 || response.status === 400)) {
        window.sessionStorage.removeItem(orderStorageKey);
      } else fail(orderFailure(response.status));
    } catch {
      if (requests.current.isLatest(request)) fail(unreachable);
    } finally { if (requests.current.isLatest(request)) setLoading(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    const guard = requests.current;
    void loadList(undefined, controller.signal);
    const saved = window.sessionStorage.getItem(orderStorageKey);
    if (saved) void show(saved, true);
    return () => { controller.abort(); guard.begin(); };
  }, [apiOrigin]);

  useEffect(() => {
    if (!order || !focusDetail.current) return;
    focusDetail.current = false;
    heading.current?.focus();
  }, [order]);

  function lookUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void show(orderId);
  }

  return <section className="account-card profile-card" aria-labelledby="pending-order-title">
    <h2 id="pending-order-title">내 주문 조회</h2>
    <CustomerOrderListView {...page} busy={listBusy} message={listMessage} selectedId={order?.id}
      onSelect={(id) => { focusDetail.current = order?.id !== id; setOrderId(id); void show(id); }}
      onRefresh={() => void loadList()} onMore={() => { if (page.nextCursor) void loadList(page.nextCursor); }} />
    <form className="account-form" onSubmit={lookUp}>
      <label htmlFor="pending-order-id">주문 번호로 찾기</label>
      <input id="pending-order-id" value={orderId} onChange={(event) => setOrderId(event.currentTarget.value)}
        placeholder="장바구니에서 생성한 주문 번호" required />
      <button type="submit" className="secondary-button">본인 주문 확인</button>
    </form>
    {loading ? <p role="status">주문을 확인하는 중입니다</p> : null}
    {message ? <p role="alert">{message}</p> : null}
    {order ? <>
      <h3 ref={heading} tabIndex={-1}>주문 상세</h3>
      <CustomerOrderDetail order={order} onClaimCreated={() => { onClaimCreated(); void show(order.id); }} />
    </> : null}
  </section>;
}
