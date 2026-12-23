import { useEffect, useRef, useState } from 'react';
import { createLatestRequestGuard } from '../fulfillment-ui';
import { formatSeoulTime } from './order-fulfillment';

type Question = { id: string; productId: string; body: string; status: string; createdAt: string };
type Message = { id: string; authorRole: string; body: string; createdAt: string;
  events: { action: string; occurredAt: string }[] };
type QuestionDetail = Omit<Question, 'createdAt'> & { messages: Message[] };
type QuestionPage = { items: Question[]; nextCursor: string | null };
/** null: 공개 화면에서 내려간 상품, undefined: 상품명을 아직 확인하지 못함 */
type QuestionProduct = { title: string } | null | undefined;

const unreachable = '서버에 연결할 수 없습니다. 다시 시도해 주세요';
const statusLabels: Record<string, string> = { OPEN: '답변 대기', ANSWERED: '답변 완료',
  PUBLISHED: '답변 완료', HIDDEN: '비공개 처리' };
const statusLabel = (status: string) => statusLabels[status] ?? '상태 확인 중';

export function questionFailure(status: number): string {
  if (status === 401 || status === 403) return '로그인이 끝났습니다. 다시 로그인한 뒤 확인해 주세요';
  if (status === 404) return '본인 문의를 찾을 수 없습니다';
  return '문의를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요';
}

/** 마지막 공개·숨김 사건이 공개일 때만 그 답변이 상품 화면에 보인다. */
function publicAnswerId(messages: Message[]): string | undefined {
  const last = messages.flatMap(({ id, events }) => events
    .filter(({ action }) => action === 'PUBLISHED' || action === 'HIDDEN').map((event) => ({ id, ...event })))
    .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt)).at(-1);
  return last?.action === 'PUBLISHED' ? last.id : undefined;
}

export function CustomerQuestionListView({ items, nextCursor, busy, message, selectedId, onSelect, onRefresh, onMore }:
QuestionPage & { busy: boolean; message: string; selectedId?: string;
  onSelect: (id: string) => void; onRefresh: () => void; onMore: () => void }) {
  return <div>
    <button type="button" className="secondary-button" disabled={busy} onClick={onRefresh}>문의 새로고침</button>
    {busy && items.length === 0 ? <p role="status">문의를 불러오는 중입니다</p> : null}
    {message ? <p role="alert">{message}</p> : null}
    {!busy && !message && items.length === 0 ? <p>접수한 문의가 없습니다. 상품 화면에서 문의할 수 있습니다</p> : null}
    <ul className="refund-case-list" aria-label="접수한 상품 문의">{items.map((item) => <li key={item.id}>
      <button type="button" className="refund-case-button" aria-pressed={selectedId === item.id}
        onClick={() => onSelect(item.id)}>
        <strong>{item.body.length > 60 ? `${item.body.slice(0, 60)}…` : item.body}</strong>
        <span>{statusLabel(item.status)} · {formatSeoulTime(item.createdAt)} 접수</span>
      </button>
    </li>)}</ul>
    {nextCursor ? <button type="button" className="secondary-button" disabled={busy} onClick={onMore}>이전 문의 더 보기</button> : null}
  </div>;
}

export function CustomerQuestionDetail({ question, product }: { question: QuestionDetail; product: QuestionProduct }) {
  const publicId = publicAnswerId(question.messages);
  return <div>
    <p><strong>{statusLabel(question.status)}</strong></p>
    {product === null ? <p>지금은 볼 수 없는 상품에 남긴 문의입니다</p> :
      <p>문의한 상품 <a className="text-link" href={`/products/${question.productId}`}>{product?.title ?? '상품 보기'}</a></p>}
    <p style={{ whiteSpace: 'pre-line' }}>{question.body}</p>
    {question.messages.length === 0 ? <p>아직 답변이 없습니다. 판매자가 답변하면 여기에 표시됩니다</p> :
      <ol className="fulfillment-event-list">{question.messages.map((item) => <li key={item.id}>
        <strong>판매자 답변</strong> · {formatSeoulTime(item.createdAt)}
        <p style={{ whiteSpace: 'pre-line' }}>{item.body}</p>
        {item.id === publicId ? <p className="section-note">상품 화면에 공개된 답변</p> : null}
      </li>)}</ol>}
  </div>;
}

export function CustomerQuestionPanel({ apiOrigin }: { apiOrigin: string }) {
  const [page, setPage] = useState<QuestionPage>({ items: [], nextCursor: null });
  const [listBusy, setListBusy] = useState(true);
  const [listMessage, setListMessage] = useState('');
  const [selected, setSelected] = useState<{ question: QuestionDetail; product: QuestionProduct }>();
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const requests = useRef(createLatestRequestGuard());
  const heading = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);

  async function loadList(cursor?: string, signal?: AbortSignal) {
    setListBusy(true); setListMessage('');
    try {
      const response = await fetch(`${apiOrigin}/customer/support/questions${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
        { credentials: 'include', cache: 'no-store', signal });
      const found = response.ok ? await response.json() as QuestionPage : undefined;
      if (signal?.aborted) return;
      if (found) setPage((prior) => ({ ...found, items: cursor ? [...prior.items, ...found.items] : found.items }));
      else setListMessage(questionFailure(response.status));
    } catch { if (!signal?.aborted) setListMessage(unreachable); }
    finally { if (!signal?.aborted) setListBusy(false); }
  }

  /** 상품명은 곁들이는 정보라 확인하지 못해도 문의는 그대로 보여 준다. */
  async function loadProduct(productId: string): Promise<QuestionProduct> {
    try {
      const response = await fetch(`${apiOrigin}/catalog/products/${encodeURIComponent(productId)}`, { cache: 'no-store' });
      if (response.status === 404) return null;
      return response.ok ? await response.json() as { title: string } : undefined;
    } catch { return undefined; }
  }

  async function show(id: string) {
    const request = requests.current.begin();
    setSelected((current) => current?.question.id === id ? current : undefined);
    setMessage(''); setLoading(true);
    const fail = (text: string) => { focusDetail.current = false; setSelected(undefined); setMessage(text); };
    try {
      const response = await fetch(`${apiOrigin}/customer/support/questions/${encodeURIComponent(id)}`,
        { credentials: 'include', cache: 'no-store' });
      const question = response.ok ? await response.json() as QuestionDetail : undefined;
      const product = question ? await loadProduct(question.productId) : undefined;
      if (!requests.current.isLatest(request)) return;
      if (question) setSelected({ question, product });
      else fail(questionFailure(response.status));
    } catch {
      if (requests.current.isLatest(request)) fail(unreachable);
    } finally { if (requests.current.isLatest(request)) setLoading(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    const guard = requests.current;
    void loadList(undefined, controller.signal);
    return () => { controller.abort(); guard.begin(); };
  }, [apiOrigin]);

  useEffect(() => {
    if (!selected || !focusDetail.current) return;
    focusDetail.current = false;
    heading.current?.focus();
  }, [selected]);

  const selectedId = selected?.question.id;
  return <section className="account-card profile-card" aria-labelledby="my-questions-title">
    <h2 id="my-questions-title">내 문의</h2>
    <CustomerQuestionListView {...page} busy={listBusy} message={listMessage} selectedId={selectedId}
      onSelect={(id) => { focusDetail.current = selectedId !== id; void show(id); }}
      onRefresh={() => { setMessage(''); void loadList(); if (selectedId) void show(selectedId); }}
      onMore={() => { if (page.nextCursor) void loadList(page.nextCursor); }} />
    {loading ? <p role="status">문의를 확인하는 중입니다</p> : null}
    {message ? <p role="alert">{message}</p> : null}
    {selected ? <>
      <h3 ref={heading} tabIndex={-1}>문의 상세</h3>
      <CustomerQuestionDetail {...selected} />
    </> : null}
  </section>;
}
