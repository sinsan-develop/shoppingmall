'use client';
import { useEffect, useRef, useState } from 'react';
import { createPgMockClient, parsePgMockAuthorize, parsePgMockReturn, PgMockHttpError, pgMockText,
  type PgMockOrder, type PgMockResult } from '../lib/pg-mock-client';
import { mockOriginNotice } from '../lib/mock-origin';
import { newId } from '../lib/new-id';

const api = process.env.NEXT_PUBLIC_API_ORIGIN ?? 'http://127.0.0.1:9092'; const origin = 'http://127.0.0.1:9091';
export const pgMockEnabled = process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_ENABLE_PG_MOCK_BROWSER === '1';
/** 이 환경에서 쓸 수 있는 모의 결제가 하나라도 있는지. */
export const mockPaymentEnabled = pgMockEnabled ||
  (process.env.NODE_ENV !== 'production' && process.env.NEXT_PUBLIC_PAYMENT_MODE === 'mock');
const readable = (error: unknown, fallback: string) => (error instanceof Error && /[가-힣]/.test(error.message) && !(error instanceof PgMockHttpError) ? error.message : fallback);

async function send(path: string, { body, requestId }: { body?: unknown; requestId?: string } = {}): Promise<unknown> {
  const response = await fetch(`${api}${path}`, { method: body === undefined ? 'GET' : 'POST', credentials: 'include', cache: 'no-store',
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(requestId ? { 'idempotency-key': requestId } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw new PgMockHttpError(response.status, await response.json().catch(() => undefined) ?? {});
  return response.json();
}

export function PgMockPayment({ orderId, disabled, onBusy, onOrder }: { orderId: string; disabled: boolean;
  onBusy: (busy: boolean) => void; onOrder: (order: PgMockOrder, message: string) => void }) {
  const [waiting, setWaiting] = useState(false); const [working, setWorking] = useState(false);
  const [message, setMessage] = useState(''); const [unconfirmed, setUnconfirmed] = useState('');
  const [wrongOrigin, setWrongOrigin] = useState('');
  const client = useRef<ReturnType<typeof createPgMockClient> | undefined>(undefined); const popup = useRef<Window | null>(null);
  const latest = useRef({ onBusy, onOrder }); latest.current = { onBusy, onOrder };
  const actions = useRef({ show: (result: PgMockResult | undefined) => { void result; }, close: () => {}, cancel: async () => {} });

  useEffect(() => {
    if (!pgMockEnabled) return;
    const notice = mockOriginNotice(window.location.origin, origin); setWrongOrigin(notice);
    if (notice) return;
    let active = true;
    const current = createPgMockClient({ webOrigin: origin, send, randomBytes: () => crypto.getRandomValues(new Uint8Array(32)), createKey: () => newId(),
      digest: async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))) });
    client.current = current;
    const close = () => { popup.current?.close(); popup.current = null; if (active) { setWaiting(false); setWorking(false); latest.current.onBusy(false); } };
    const show = (result: PgMockResult | undefined) => {
      if (!active || !result) return;
      const text = pgMockText(result.kind); setMessage(text); setUnconfirmed(result.kind === 'unconfirmed' ? result.attemptId ?? '' : '');
      if (result.order) latest.current.onOrder(result.order, text);
    };
    const cancel = async () => {
      popup.current?.close(); popup.current = null;
      if (active) setWorking(true);
      try { await current.cancel(); close(); if (active) setMessage(pgMockText('cancelled')); }
      catch { if (active) { setWorking(false); setMessage('결제창 취소를 확인하지 못했습니다. 취소를 다시 눌러 주세요'); } }
    };
    actions.current = { show, close, cancel };
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || !popup.current || event.source !== popup.current) return;
      popup.current.close(); popup.current = null; setWorking(true);
      current.accept(event.data).then(show, (error) => { if (active) setMessage(readable(error, '결제창 결과를 확인하지 못했습니다')); return current.cancel().catch(() => undefined); }).finally(close);
    };
    window.addEventListener('message', receive);
    const timer = window.setInterval(() => { if (popup.current?.closed) void cancel(); }, 500);
    return () => { active = false; window.removeEventListener('message', receive); window.clearInterval(timer);
      void current.cancel().catch(() => undefined); current.invalidate(); client.current = undefined; popup.current?.close(); popup.current = null;
      latest.current.onBusy(false); };
  }, [orderId]);
  if (!pgMockEnabled) return null;

  async function start() {
    if (!client.current || waiting || working || disabled) return;
    // 팝업은 누른 순간에 열어야 브라우저가 막지 않는다
    const opened = window.open('about:blank', '_blank', 'popup,width=480,height=680');
    if (!opened) { setMessage('팝업을 허용한 뒤 다시 결제해 주세요'); return; }
    popup.current = opened; setWaiting(true); setMessage(''); setUnconfirmed(''); onBusy(true);
    try {
      const result = await client.current.start(orderId);
      if (result.kind === 'ready') opened.location.replace(result.authorizeUrl);
      else { actions.current.show(result); actions.current.close(); }
    } catch (error) { actions.current.close(); setMessage(readable(error, '결제창을 열지 못했습니다')); }
  }
  async function reconcile() {
    if (!client.current || working || disabled) return;
    setWorking(true); onBusy(true);
    try { actions.current.show(await client.current.reconcile(orderId, unconfirmed)); }
    catch { setMessage(pgMockText('unconfirmed')); } finally { setWorking(false); onBusy(false); }
  }
  return <section aria-label="PG 브라우저 모의 결제">
    <p>별도 모의 결제창에서 결과를 고릅니다. 실제 PG 결제나 청구는 발생하지 않습니다.</p>
    <button type="button" className="primary-button" disabled={disabled || waiting || working || !!wrongOrigin} onClick={() => void start()}>PG 브라우저 모의 결제</button>
    {wrongOrigin ? <p role="status">{wrongOrigin}</p> : null}
    {waiting ? <button type="button" className="secondary-button" disabled={working} onClick={() => void actions.current.cancel()}>결제창 닫고 취소</button> : null}
    {unconfirmed ? <button type="button" className="secondary-button" disabled={disabled || working} onClick={() => void reconcile()}>서버 처리 재확인</button> : null}
    {message ? <p role="status">{message}</p> : null}
  </section>;
}

const outcomes = [['approve', '모의 승인'], ['decline', '모의 거절'], ['delay', '모의 지연'], ['cancel', '모의 취소'], ['fail', '모의 실패']] as const;
const restart = '이 결제창은 더 이상 쓸 수 없습니다. 원래 화면에서 결제를 다시 시작해 주세요';
/** The simulated provider window. It never signs anyone in and never shows a payment as finished. */
export function PgMockAuthorize() {
  const proof = useRef<ReturnType<typeof parsePgMockAuthorize> | undefined>(undefined); const initialized = useRef(false);
  const [ready, setReady] = useState(false); const [message, setMessage] = useState(''); const [appUrl, setAppUrl] = useState('');
  useEffect(() => {
    if (initialized.current) return; initialized.current = true;
    const url = window.location.href; window.history.replaceState(null, '', window.location.pathname);
    try { if (!pgMockEnabled) throw new Error(restart); proof.current = parsePgMockAuthorize(url, origin); setReady(true); } catch { setMessage(restart); }
  }, []);
  async function decide(outcome: string) {
    const input = proof.current; if (!input) return;
    proof.current = undefined; setReady(false);
    try {
      const { returnUrl } = await send('/payments/pg-mock/decision', { body: { ...input, outcome } }) as { returnUrl: string };
      const app = 'owoolmall-dev://payments/pg-mock/return#'; const toApp = returnUrl.startsWith(app);
      parsePgMockReturn(toApp ? `${origin}/payments/pg-mock/return#${returnUrl.slice(app.length)}` : returnUrl, origin);
      if (toApp) { setAppUrl(returnUrl); setMessage('선택했습니다. 앱이 열리지 않으면 아래 링크를 눌러 주세요'); }
      window.location.replace(returnUrl);
    } catch { setMessage(restart); }
  }
  return <main className="shell"><p>개발 전용 · 실제 PG 아님</p><h1>모의 결제창</h1><p>결과를 고르면 원래 화면으로 돌아갑니다. 카드 정보는 받지 않습니다.</p>
    {outcomes.map(([outcome, label]) => <p key={outcome}><button type="button" className={outcome === 'approve' ? 'primary-button' : 'secondary-button'} disabled={!ready} onClick={() => void decide(outcome)}>{label}</button></p>)}
    {message ? <p role="status">{message}</p> : null}{appUrl ? <p><a href={appUrl}>앱으로 돌아가기</a></p> : null}</main>;
}
export function PgMockReturn() {
  const [message, setMessage] = useState('결제창 결과를 전달하고 있습니다'); const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return; handled.current = true;
    const url = window.location.href; window.history.replaceState(null, '', window.location.pathname);
    try {
      if (!pgMockEnabled || !window.opener) throw new Error(restart);
      window.opener.postMessage(parsePgMockReturn(url, origin), origin); setMessage('원래 화면에서 결제 결과를 확인해 주세요');
    } catch { setMessage(restart); }
  }, []);
  return <main className="shell"><h1>모의 결제 복귀</h1><p role="status">{message}</p></main>;
}
