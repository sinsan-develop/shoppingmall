'use client';

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { newId } from '../../../lib/new-id';

type PublicAnswer = { questionId: string; question: string; answer: string };
const apiOrigin = process.env.NEXT_PUBLIC_API_ORIGIN ??
  (process.env.NODE_ENV === 'production' ? undefined : 'http://127.0.0.1:9092');

export function QuestionNotice({ kind }: { kind: 'login' | 'accepted' | 'blank' }) {
  if (kind === 'blank') return <>문의 내용을 입력해 주세요</>;
  // 새 창으로 열어 작성 중인 문의 내용이 남게 한다
  if (kind === 'login') return <>구매자 로그인 후 문의를 등록할 수 있습니다. 다른 역할이면 로그아웃한 뒤 구매자로 로그인하고 이 화면에서 다시 등록해 주세요{' '}
    <a className="text-link" href="/login" target="_blank">로그인(새 창)</a></>;
  return <>문의를 접수했습니다. 답변은 <a className="text-link" href="/account/customer">내 쇼핑의 내 문의</a>에서
    확인할 수 있고, 관리자가 공개하면 이 화면에도 표시됩니다</>;
}

export function ProductQuestions({ productId,title }: { productId: string; title: string }) {
  const [answers,setAnswers] = useState<PublicAnswer[]>([]);
  const [loading,setLoading] = useState(true);
  const [failed,setFailed] = useState(false);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState<ReactNode>('');
  const keys = useRef(new Map<string,string>());

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    if (!apiOrigin) { setLoading(false); setFailed(true); return () => controller.abort(); }
    fetch(`${apiOrigin}/catalog/products/${encodeURIComponent(productId)}/questions`,
      { signal: controller.signal,cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('Q&A unavailable');
        return response.json() as Promise<PublicAnswer[]>;
      }).then((items) => { if (!controller.signal.aborted) setAnswers(items); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [productId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!apiOrigin || busy) return;
    const form = event.currentTarget;
    const text = String(new FormData(form).get('text') ?? '').trim();
    if (!text) {
      setMessage(<QuestionNotice kind="blank" />);
      form.querySelector('textarea')?.focus();
      return;
    }
    const identity = `${productId}|${text}`;
    const key = keys.current.get(identity) ?? newId();
    keys.current.set(identity,key);
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`${apiOrigin}/customer/support/questions`, {
        method: 'POST',credentials: 'include',headers: {
          'content-type': 'application/json','idempotency-key': key },
        body: JSON.stringify({ productId,text }),
      });
      if (response.status === 401 || response.status === 403) {
        setMessage(<QuestionNotice kind="login" />); return;
      }
      if (response.status === 404) { setMessage('현재 공개 상품을 확인해 주세요'); return; }
      if (response.status === 409) { setMessage('같은 요청키의 다른 문의가 있습니다'); return; }
      if (!response.ok) { setMessage('접수 결과를 확인하지 못했습니다. 같은 내용으로 다시 시도해 주세요'); return; }
      keys.current.delete(identity);
      form.reset();
      setMessage(<QuestionNotice kind="accepted" />);
    } catch { setMessage('접수 결과를 확인하지 못했습니다. 같은 내용으로 다시 시도해 주세요'); }
    finally { setBusy(false); }
  }

  return <section className="detail-description" aria-labelledby="product-questions-title">
    <h2 id="product-questions-title">상품 문의</h2>
    <p>구매 전에도 문의할 수 있습니다. 질문과 판매자 답변은 관리자 공개 승인 후 Q&amp;A에 표시됩니다.</p>
    {loading ? <p role="status">공개 문의를 불러오는 중</p> : failed ?
      <p role="alert">공개 문의를 불러오지 못했습니다</p> : answers.length === 0 ?
      <p>공개된 문의가 없습니다.</p> : <ol>{answers.map((item) => <li key={item.questionId}>
        <p><strong>질문</strong> {item.question}</p><p><strong>답변</strong> {item.answer}</p>
      </li>)}</ol>}
    <form className="account-form" onSubmit={submit}>
      <label htmlFor="product-question-text">{title} 문의 내용</label>
      <textarea id="product-question-text" name="text" rows={4} maxLength={2000} required />
      <button type="submit" className="primary-button" disabled={busy || !apiOrigin}>문의 등록</button>
    </form>
    {message ? <p role="status">{message}</p> : null}
  </section>;
}
