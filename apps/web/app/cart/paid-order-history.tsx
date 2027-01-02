'use client';

import { useEffect, useRef, useState } from 'react';
import { readable } from './coupon-text';
import { customerLoginText } from '../../lib/customer-login-text';

export type PaidOrderSummary = { id: string; status: 'PAID'; createdAt: string; paidAt: string;
  payableWon: number; productSummary: { productName: string; optionName: string; lineCount: number } };
export type PaidOrderPage = { items: PaidOrderSummary[]; nextCursor: string | null };

const listLost = '연결이 끊겨 이전 주문을 불러오지 못했습니다. 다시 조회해 주세요';

export async function fetchPaidOrders(apiBase: string, cursor?: string,
  send: typeof fetch = fetch, signal?: AbortSignal): Promise<PaidOrderPage> {
  const query = new URLSearchParams({ status: 'PAID', limit: '20' });
  if (cursor) query.set('cursor', cursor);
  const response = await send(`${apiBase}/customer/checkout/orders?${query}`,
    { credentials: 'include', cache: 'no-store', signal });
  if (response.status === 401 || response.status === 403)
    throw new Error(customerLoginText);
  if (!response.ok) throw new Error('이전 주문을 불러오지 못했습니다. 다시 조회해 주세요');
  return response.json() as Promise<PaidOrderPage>;
}

export async function fetchPaidOrder<T extends { id: string; status: string }>(apiBase: string,
  id: string, send: typeof fetch = fetch): Promise<T> {
  const response = await send(`${apiBase}/customer/checkout/orders/${encodeURIComponent(id)}`,
    { credentials: 'include', cache: 'no-store' });
  if (response.status === 401 || response.status === 403)
    throw new Error(customerLoginText);
  if (response.status === 404) throw new Error('본인 주문을 다시 확인해 주세요');
  if (!response.ok) throw new Error('주문을 열지 못했습니다. 잠시 뒤 다시 선택해 주세요');
  const order = await response.json() as T;
  if (order.status !== 'PAID' || order.id !== id) throw new Error('결제완료 주문을 다시 선택해 주세요');
  return order;
}

/** 안내는 누른 버튼 바로 아래에 보인다: 'refresh', 'more' 또는 주문 id. */
export function PaidOrderHistoryView({ items, nextCursor, busy, message, messageAt = 'refresh', selectedId,
  onSelect, onRefresh, onMore }: PaidOrderPage & { busy: boolean; message: string; messageAt?: string;
  selectedId?: string; onSelect: (id: string) => void; onRefresh: () => void; onMore: () => void }) {
  const notice = (at: string) => message && messageAt === at ? <p role="alert">{message}</p> : null;
  // disabled를 쓰면 누른 버튼의 키보드 위치가 사라지므로 aria-disabled로 알리고 동작만 막는다
  return <section className="refund-card" aria-labelledby="paid-order-history-heading">
    <h2 id="paid-order-history-heading">이전 결제완료 주문</h2>
    <p>취소·환불을 확인할 주문을 선택해 주세요.</p>
    <button type="button" className="secondary-button" aria-disabled={busy} onClick={onRefresh}>주문 목록 새로고침</button>
    {notice('refresh')}
    {!busy && items.length === 0 && !message ? <p>결제완료 주문이 없습니다.</p> : null}
    <ul className="refund-case-list">{items.map((item) => <li key={item.id}>
      <button type="button" className="refund-case-button" id={`paid-order-${item.id}`} aria-disabled={busy}
        aria-pressed={selectedId === item.id} onClick={() => onSelect(item.id)}>
        <strong>{item.productSummary.productName || '주문 상품'} · {item.productSummary.optionName}
          {item.productSummary.lineCount > 1 ? ` 외 ${item.productSummary.lineCount - 1}개 품목` : ''}</strong>
        <span>{new Date(item.createdAt).toLocaleString('ko-KR')} · {item.payableWon.toLocaleString('ko-KR')}원</span>
        <span>주문 {item.id} · 취소·환불 확인</span>
      </button>
      {notice(item.id)}
    </li>)}</ul>
    {nextCursor ? <button type="button" className="secondary-button" aria-disabled={busy} onClick={onMore}>이전 주문 더 보기</button> : null}
    {notice('more')}
  </section>;
}

export default function PaidOrderHistory({ apiBase, disabled, selectedId, onSelect }: {
  apiBase: string; disabled: boolean; selectedId?: string; onSelect: (id: string) => Promise<void> }) {
  const [page, setPage] = useState<PaidOrderPage>({ items: [], nextCursor: null });
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [messageAt, setMessageAt] = useState('refresh');
  const focusNext = useRef('');
  useEffect(() => {
    // 더 보기 뒤에는 새로 나온 첫 주문에서 이어서 이동한다
    if (focusNext.current) document.getElementById(`paid-order-${focusNext.current}`)?.focus();
    focusNext.current = '';
  }, [page]);
  useEffect(() => {
    const controller = new AbortController();
    fetchPaidOrders(apiBase, undefined, fetch, controller.signal).then((found) => {
      if (!controller.signal.aborted) setPage(found);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setMessage(readable(error, listLost));
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [apiBase]);
  async function load(cursor?: string) {
    if (busy || disabled) return;
    setBusy(true); setMessage(''); setMessageAt(cursor ? 'more' : 'refresh');
    try {
      const found = await fetchPaidOrders(apiBase, cursor);
      focusNext.current = cursor ? found.items[0]?.id ?? '' : '';
      setPage((prior) => ({ items: cursor ? [...prior.items, ...found.items] : found.items,
        nextCursor: found.nextCursor }));
    } catch (error) { setMessage(readable(error, listLost)); }
    finally { setBusy(false); }
  }
  async function select(id: string) {
    if (busy || disabled) return;
    setBusy(true); setMessage(''); setMessageAt(id);
    try { await onSelect(id); }
    catch (error) { setMessage(readable(error, '연결이 끊겨 주문을 열지 못했습니다. 다시 선택해 주세요')); }
    finally { setBusy(false); }
  }
  return <PaidOrderHistoryView {...page} busy={busy || disabled} message={message} messageAt={messageAt}
    selectedId={selectedId} onSelect={(id) => void select(id)}
    onRefresh={() => void load()} onMore={() => { if (page.nextCursor) void load(page.nextCursor); }} />;
}
