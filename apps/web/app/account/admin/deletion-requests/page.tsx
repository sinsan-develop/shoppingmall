'use client';

import { useEffect, useState } from 'react';

const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ??
  (process.env.NODE_ENV === 'production' ? undefined : 'http://127.0.0.1:9092');

type DeletionRequest = { id: string; accountId: string; contacts: string[]; status: string; requestedAt: string };
type DeletionRequestPage = { total: number; pageSize: number; items: DeletionRequest[] };

export function AdminDeletionRequestsView({ data, page, busy, onPage }: {
  data: DeletionRequestPage; page: number; busy: boolean; onPage: (page: number) => void;
}) {
  const last = Math.max(1, Math.ceil(data.total / data.pageSize));
  return <>
    <p>처리하지 않은 요청 {data.total.toLocaleString('ko-KR')}건 · 오래된 순서</p>
    <p>이 화면은 조회만 합니다. 실제 계정 삭제와 개인정보 보존 기준은 아직 정해지지 않았습니다</p>
    {data.total === 0 ? <p>접수된 탈퇴 요청이 없습니다</p> : null}
    <ul className="seller-review-list">{data.items.map((item) =>
      <li key={item.id} className="seller-review-item">
        <h2>{item.contacts.join(', ') || '연락처 없음'}</h2>
        <p>상태: {item.status === 'in_review' ? '검토 중' : '검토 대기'}</p>
        <p>접수 시각: {new Date(item.requestedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</p>
        <p>계정 번호: {item.accountId}</p>
      </li>)}</ul>
    {last > 1 || page > 1 ? <nav aria-label="탈퇴 요청 쪽 이동">
      <button type="button" className="secondary-button" disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>이전</button>
      {' '}{page} / {last}{' '}
      <button type="button" className="secondary-button" disabled={busy || page >= last} onClick={() => onPage(page + 1)}>다음</button>
    </nav> : null}
  </>;
}

export default function AdminDeletionRequestsPage() {
  const [state, setState] = useState<'loading' | 'ready' | 'forbidden' | 'unavailable'>('loading');
  const [data, setData] = useState<DeletionRequestPage>();
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!apiOrigin) { setState('unavailable'); return; }
    const controller = new AbortController();
    setState('loading');
    async function load() {
      const response = await fetch(`${apiOrigin}/admin/deletion-requests?page=${page}`,
        { credentials: 'include', cache: 'no-store', signal: controller.signal });
      if (response.ok) { setData(await response.json() as DeletionRequestPage); setState('ready'); return; }
      setData(undefined);
      setState([401, 403].includes(response.status) ? 'forbidden' : 'unavailable');
    }
    load().catch((error: unknown) => {
      if (error instanceof Error && error.name !== 'AbortError') { setData(undefined); setState('unavailable'); }
    });
    return () => controller.abort();
  }, [page]);

  return <main id="main-content" tabIndex={-1} className="shell account-shell">
    <a className="text-link" href="/account">내 계정으로 돌아가기</a>
    <section className="account-card account-wide" aria-labelledby="deletion-requests-title">
      <p className="eyebrow">어울몰 운영자</p><h1 id="deletion-requests-title">탈퇴 요청 확인</h1>
      {state === 'loading' ? <p role="status">탈퇴 요청을 확인하는 중입니다</p> : null}
      {state === 'forbidden' ? <p role="alert">운영자 로그인이 필요합니다. <a className="text-link" href="/login">로그인</a></p> : null}
      {state === 'unavailable' ? <p role="alert">탈퇴 요청을 불러오지 못했습니다. 화면을 다시 열어 주세요</p> : null}
      {data ? <AdminDeletionRequestsView data={data} page={page} busy={state === 'loading'} onPage={setPage} /> : null}
    </section>
  </main>;
}
