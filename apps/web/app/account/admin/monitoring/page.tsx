'use client';

import { useEffect, useState, type FormEvent } from 'react';

type Filters = { from: string; to: string; sellerId: string; orderStatus: string; claimStatus: string };
type Timed = { id: string; sellerId: string; createdAt: string };
type Overview = { asOf: string;
  summary: { orderCount: number; goodsSalesWon: number; publishedOptionCount: number;
    soldOutOptionCount: number; claimCount: number; pendingApprovalCount: number; openQuestionCount: number };
  pendingApprovals: (Timed & { kind: string })[];
  stockIssues: { optionId: string; productId: string; sellerId: string; sellableQuantity: number }[];
  openQuestions: (Timed & { productId: string })[];
  openClaims: (Timed & { shipmentOrderId: string; status: string })[];
  failedPayments: { attemptId: string; orderId: string; status: string; orderStatus: string;
    amountScope: 'checkout_total'; requestedWon: number; createdAt: string }[];
  unshipped: { shipmentOrderId: string; orderId: string; sellerId: string; sellerName: string;
    status: string; expectedShipDate: string; paidAt: string }[] };
type Props = Filters & { overview: Overview | null; busy: boolean; error: string;
  sellerError?: string;
  sellers?: { id: string; displayName: string }[];
  onFilter: (filters: Filters) => void };
const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ??
  (process.env.NODE_ENV === 'production' ? undefined : 'http://127.0.0.1:9092');
const won = (value: number) => `${value.toLocaleString('ko-KR')}원`;
const time = (value: string) => new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' });

function ExceptionList({ title, items }: { title: string;
  items: { id: string; detail: string; href?: string }[] }) {
  return <section className="account-card profile-card">
    <h2>{title} <small>{items.length}건 표시</small></h2>
    {items.length === 0 ? <p>해당 항목이 없습니다.</p> : <ul className="catalog-list">
      {items.map((item) => <li key={item.id}>
        {item.href ? <a className="text-link" href={item.href}>{item.detail}</a> : item.detail}
        {' '}<small>근거 {item.id}</small>
      </li>)}
    </ul>}
  </section>;
}

export function AdminMonitoringView({ overview, from, to, sellerId, orderStatus,
  claimStatus, busy, error, sellerError = '', sellers = [], onFilter }: Props) {
  const sellerName = sellerId
    ? sellers.find((seller) => seller.id === sellerId)?.displayName ?? sellerId : '전체';
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    onFilter({ from: String(data.get('from') ?? ''), to: String(data.get('to') ?? ''),
      sellerId: String(data.get('sellerId') ?? ''), orderStatus: String(data.get('orderStatus') ?? ''),
      claimStatus: String(data.get('claimStatus') ?? '') });
  }
  return <main className="account-page">
    <a className="text-link" href="/account">내 계정으로</a>
    <header className="account-card profile-card">
      <h1>관리자 관제</h1>
      <p>주문·상품매출·재고·클레임과 처리할 예외를 확인합니다. 자동 경보는 제공하지 않습니다.</p>
      {overview ? <p>조회 시점 {time(overview.asOf)} · 목록은 각 최대 50건</p> : null}
    </header>
    <form className="account-card profile-card" onSubmit={submit} aria-label="관제 조회 조건">
      <label>시작일 <input name="from" type="date" defaultValue={from} required /></label>
      <label>종료일 <input name="to" type="date" defaultValue={to} required /></label>
      <label>판매자 <select name="sellerId" defaultValue={sellerId}>
        <option value="">전체 판매자</option>
        {sellers.map((seller) => <option key={seller.id} value={seller.id}>{seller.displayName}</option>)}
      </select></label>
      <label>주문 상태 <select name="orderStatus" defaultValue={orderStatus}>
        <option value="">전체</option>
        {['PENDING_PAYMENT','EXPIRED','PAID'].map((status) =>
          <option key={status} value={status}>{status}</option>)}
      </select></label>
      <label>클레임 상태 <select name="claimStatus" defaultValue={claimStatus}>
        <option value="">전체</option>
        {['REQUESTED','SELLER_REPLIED','APPROVED','REJECTED','REFUND_PROCESSING','REFUNDED','REVIEW_REQUIRED']
          .map((status) => <option key={status} value={status}>{status}</option>)}
      </select></label>
      <button className="primary-button" type="submit" disabled={busy}>조회</button>
      <button className="secondary-button" type="submit" disabled={busy}>새로고침</button>
      {sellerError ? <p role="status">{sellerError}</p> : null}
    </form>
    {error ? <p className="account-card" role="alert">{error}</p> : null}
    {busy ? <p role="status">조회 중입니다.</p> : null}
    {overview ? <>
      <section className="account-card profile-card" aria-label="관제 요약">
        <h2>요약</h2>
        <p>{`적용 조건: ${from} ~ ${to} · 판매자 ${sellerName} · 주문 상태 ${
          orderStatus || '전체'} · 클레임 상태 ${claimStatus || '전체'}`}</p>
        <p>주문 생성 {overview.summary.orderCount}건 · 상품매출 {won(overview.summary.goodsSalesWon)}
          <small> (결제 시점, 배송비 제외·환불 차감 전)</small></p>
        <p>공개 옵션 {overview.summary.publishedOptionCount}개 · 재고 이상 {overview.summary.soldOutOptionCount}개</p>
        <p>클레임 접수 {overview.summary.claimCount}건 · 승인 대기 {overview.summary.pendingApprovalCount}건 ·
          미처리 문의 {overview.summary.openQuestionCount}건</p>
        <small>주문은 기간 내 생성, 상품매출·미출고는 기간 내 결제, 클레임은 기간 내 접수 기준입니다.
          재고·승인 대기·미처리 문의는 현재 상태입니다. 아래 클레임 목록은 상태를 고르지 않으면
          기간과 관계없이 처리할 것을 모두 보입니다.</small>
      </section>
      <div className="catalog-admin-grid">
        <ExceptionList title="승인 대기"
          items={overview.pendingApprovals.map((item) => ({ id: item.id,
            href: `${item.kind === 'shipping' ? '/account/admin/shipping' : '/account/admin/proposals'}#${
              item.kind === 'product' ? 'proposal' : item.kind === 'sale_stop' ? 'sale-stop' : item.kind
            }-${encodeURIComponent(item.id)}`,
            detail: `${item.kind} · 판매자 ${item.sellerId}` }))} />
        <ExceptionList title="실패 결제 시도"
          items={overview.failedPayments.map((item) => ({ id: item.attemptId,
            detail: `${item.status} · 통합 주문 ${item.orderId} · 통합 결제 요청액 ${won(item.requestedWon)} · 현재 주문 ${
              item.orderStatus === 'PAID' ? '결제완료(이전 실패 이력)' : item.orderStatus
            } · 시도 ${time(item.createdAt)}` }))} />
        <ExceptionList title="미출고"
          items={overview.unshipped.map((item) => ({ id: item.shipmentOrderId,
            href: `/account/admin/fulfillment?id=${encodeURIComponent(item.shipmentOrderId)}`,
            detail: `${item.sellerName} · ${item.status} · 출고 예정 ${item.expectedShipDate}` }))} />
        <ExceptionList title="재고 이상"
          items={overview.stockIssues.map((item) => ({ id: item.optionId,
            href: `/products/${encodeURIComponent(item.productId)}`,
            detail: `상품 ${item.productId} · 판매 가능 ${item.sellableQuantity}개` }))} />
        <ExceptionList title="미처리 문의"
          items={overview.openQuestions.map((item) => ({ id: item.id,
            href: `/account/admin/support/questions?id=${encodeURIComponent(item.id)}`,
            detail: `상품 ${item.productId} · ${time(item.createdAt)}` }))} />
        <ExceptionList title="클레임"
          items={overview.openClaims.map((item) => ({ id: item.id,
            href: `/account/admin/support/claims?id=${encodeURIComponent(item.id)}`,
            detail: `${item.status} · 발송 주문 ${item.shipmentOrderId}` }))} />
      </div>
    </> : null}
  </main>;
}

function seoulToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric',
    month: '2-digit', day: '2-digit' }).format(new Date());
}

export default function AdminMonitoringPage() {
  const today = seoulToday();
  const [filters, setFilters] = useState<Filters>({ from: today, to: today,
    sellerId: '', orderStatus: '', claimStatus: '' });
  const [overview, setOverview] = useState<Overview | null>(null);
  const [sellers, setSellers] = useState<{ id: string; displayName: string }[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [sellerError, setSellerError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setBusy(true); setError(''); setOverview(null);
      try {
        if (!apiOrigin) throw new Error('API 주소가 설정되지 않았습니다.');
        const session = await fetch(`${apiOrigin}/auth/me`, {
          credentials: 'include', signal: controller.signal, cache: 'no-store',
        });
        if (!session.ok) throw new Error('관리자 로그인이 필요합니다.');
        const actor = await session.json();
        if (actor.role !== 'admin') throw new Error('관리자만 조회할 수 있습니다.');
        const params = new URLSearchParams(filters);
        const response = await fetch(`${apiOrigin}/admin/monitoring?${params}`, {
          credentials: 'include', signal: controller.signal, cache: 'no-store',
        });
        if (!response.ok) throw new Error(`관제 조회에 실패했습니다. (${response.status})`);
        const data = await response.json() as Overview;
        if (!controller.signal.aborted) setOverview(data);
        if (sellers.length === 0) {
          try {
            const sellerResponse = await fetch(`${apiOrigin}/catalog/sellers`, {
              signal: controller.signal, cache: 'no-store',
            });
            if (!sellerResponse.ok) throw new Error('seller list unavailable');
            const list = await sellerResponse.json();
            if (!controller.signal.aborted) {
              setSellers(Array.isArray(list) ? list : list.items ?? []);
              setSellerError('');
            }
          } catch {
            if (!controller.signal.aborted) setSellerError('판매자 선택지를 불러오지 못했습니다. 새로고침해 주세요.');
          }
        }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError) ? reason.message :
          '연결이 끊겨 조회하지 못했습니다. 다시 조회해 주세요.');
      } finally { if (!controller.signal.aborted) setBusy(false); }
    }
    void load();
    return () => controller.abort();
  }, [filters]);
  return <AdminMonitoringView key={`${filters.from}-${filters.to}-${filters.sellerId}-${filters.orderStatus}-${filters.claimStatus}`}
    {...filters} overview={overview} sellers={sellers} busy={busy} error={error} sellerError={sellerError}
    onFilter={setFilters} />;
}
