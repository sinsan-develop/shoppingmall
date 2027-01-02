import { CustomerApiError, type CustomerApi, type Order } from './customer-api';
import { base64url, fragments } from './kakao-mock-core';
import { koreaTime } from './korean';

const proof = /^[A-Za-z0-9_-]{43}$/;
const returnUrl = 'owoolmall-dev://payments/pg-mock/return';
export type PgMockKind = 'paid' | 'declined' | 'pending' | 'review' | 'cancelled' | 'failed' | 'unconfirmed';
export type PgMockResult = { kind: PgMockKind; attemptId?: string; order?: Order };
/** 고객에게 그대로 보여 줄 수 있는 안내 */
export class PgMockNotice extends Error {}
const mismatch = () => new PgMockNotice('결제창 결과를 확인하지 못했습니다. 결제를 취소하거나 다시 시작해 주세요');
export const isPgMockReturn = (url: string) => url.startsWith(`${returnUrl}#`);

export function pgMockText(kind: PgMockKind): string {
  return { paid: 'PG 모의 결제 승인과 주문 확정을 확인했습니다. 주문·배송에서 확인하세요', declined: 'PG 모의 결제가 거절됐습니다. 다시 결제할 수 있습니다',
    pending: 'PG 모의 결제가 아직 확인되지 않았습니다. 주문은 결제 대기 상태입니다', review: '결제 결과에 확인이 필요합니다. 결제 완료로 처리되지 않았습니다',
    cancelled: 'PG 모의 결제를 취소했습니다. 주문은 결제 대기 상태입니다', failed: '모의 결제창에서 실패했습니다. 다시 결제할 수 있습니다',
    unconfirmed: '결제 처리 결과를 확인하지 못했습니다. 장바구니에서 서버 처리 재확인을 눌러 주세요' }[kind];
}

/** One payment at a time. Proofs stay in memory; only re-read server state decides the result. */
export function createPgMockFlow({ api, ...config }: { randomBytes: () => Uint8Array; createKey: () => string;
  digest: (value: string) => Promise<Uint8Array>; openUrl: (url: string) => Promise<unknown>;
  api: Pick<CustomerApi, 'startPgMock' | 'completePgMock' | 'cancelPgMock' | 'reconcilePgMock' | 'paymentAttempt' | 'order'> }) {
  type Draft = { orderId: string; requestId: string; state: string; verifier: string };
  let generation = 0; let starting = false; let exchange: Promise<unknown> | undefined; let draft: Draft | undefined;
  let pending: Draft & { transactionId: string; attemptId: string; expires: number } | undefined;
  const clear = () => { pending = undefined; draft = undefined; };
  const random = () => { const bytes = config.randomBytes(); if (bytes.length !== 32) throw mismatch(); return base64url(bytes); };

  async function confirm(orderId: string, attemptId: string, lost: boolean): Promise<PgMockResult> {
    try {
      const attempt = await api.paymentAttempt(orderId, attemptId); const order = await api.order(orderId);
      const kind = attempt.status === 'APPROVED' ? order.status === 'PAID' ? 'paid' : 'unconfirmed' :
        attempt.status === 'DECLINED' ? 'declined' : attempt.status === 'REVIEW_REQUIRED' ? 'review' : lost ? 'unconfirmed' : 'pending';
      return { kind, attemptId, order };
    } catch { return { kind: 'unconfirmed', attemptId }; }
  }
  async function cancel(): Promise<void> {
    if (exchange) await exchange;
    if (starting) throw mismatch();
    const flow = pending;
    if (flow && flow.expires > Date.now()) {
      try { await api.cancelPgMock({ transactionId: flow.transactionId, state: flow.state, verifier: flow.verifier }); }
      // 서버가 이미 닫은 거래면 앱의 증명만 버린다
      catch (error) { if (!(error instanceof CustomerApiError) || ['offline', 'unavailable'].includes(error.code)) throw error; }
    }
    if (pending === flow) clear();
  }
  function startProblem(error: unknown): Error {
    if (!(error instanceof CustomerApiError) || error.code === 'offline') return new PgMockNotice('결제창을 열지 못했습니다. 같은 버튼으로 다시 확인해 주세요');
    if (error.code === 'conflict' && error.detail?.status === 'transaction_active' && error.detail.expiresAt)
      return new PgMockNotice(`이전 결제창이 아직 열려 있습니다. ${koreaTime(error.detail.expiresAt)} 이후 다시 시작해 주세요`);
    if (error.status === 429) { draft = undefined; return new PgMockNotice('결제 시도가 많습니다. 잠시 후 다시 시작해 주세요'); }
    if (error.code === 'unavailable') return new PgMockNotice('결제창을 열지 못했습니다. 같은 버튼으로 다시 확인해 주세요');
    draft = undefined;
    if (error.detail?.reason === 'Reservation cancelled') return error;
    return error.code === 'not_found' ? new PgMockNotice('이 주문은 PG 모의 결제를 사용할 수 없습니다') :
      error.code === 'conflict' ? new PgMockNotice('주문·결제 상태가 변경됐습니다. 주문 상태를 재조회해 주세요') : error;
  }

  return {
    async start(orderId: string): Promise<{ kind: 'waiting' } | PgMockResult> {
      if (pending && pending.expires <= Date.now()) clear();
      if (starting || exchange || pending) throw new PgMockNotice('진행 중인 결제를 먼저 마치거나 취소해 주세요');
      starting = true; const current = ++generation; let authorizeUrl: string;
      try {
        if (draft?.orderId !== orderId) draft = { orderId, requestId: config.createKey(), state: random(), verifier: random() };
        const own = draft; const digest = await config.digest(own.verifier); if (digest.length !== 32) throw mismatch();
        const result = await api.startPgMock({ client: 'android', orderId, state: own.state, challenge: base64url(digest), method: 'S256' }, own.requestId);
        const url = new URL(result.authorizeUrl); const parts = fragments(url, ['transactionId', 'decisionTicket']);
        if (current !== generation || result.mockOnly !== true || url.origin !== 'http://127.0.0.1:9091' || url.pathname !== '/payments/pg-mock/authorize' ||
            !proof.test(result.transactionId) || parts.transactionId !== result.transactionId || !proof.test(parts.decisionTicket ?? '') || !result.attempt?.id) throw mismatch();
        // 기기 시계가 서버와 달라도 정상 응답을 버리지 않고, 기다리는 시간만 제한한다
        pending = { ...own, transactionId: result.transactionId, attemptId: result.attempt.id, expires: Date.now() + 300_000 };
        authorizeUrl = result.authorizeUrl;
      } catch (error) {
        if (error instanceof CustomerApiError && error.detail?.status === 'reconcile_required' && error.detail.attemptId) {
          draft = undefined; return { kind: 'unconfirmed', attemptId: error.detail.attemptId };
        }
        throw startProblem(error);
      } finally { starting = false; }
      try { await config.openUrl(authorizeUrl); }
      catch { await cancel().catch(() => undefined); clear(); throw new PgMockNotice('브라우저를 열지 못했습니다. 다시 시도해 주세요'); }
      return { kind: 'waiting' };
    },
    /** Returns undefined when the customer signed out while the server was answering. */
    async accept(value: string): Promise<PgMockResult | undefined> {
      const flow = pending; let parts: Record<string, string>;
      if (!flow || exchange || flow.expires <= Date.now() || !isPgMockReturn(value)) throw mismatch();
      try { parts = fragments(new URL(value), ['transactionId', 'state', 'code', 'error']); } catch { throw mismatch(); }
      if (Object.keys(parts).length !== 3 || parts.transactionId !== flow.transactionId || parts.state !== flow.state ||
          !(proof.test(parts.code ?? '') || ['cancelled', 'mock_failed'].includes(parts.error))) throw mismatch();
      clear();
      if (parts.error) return { kind: parts.error === 'cancelled' ? 'cancelled' : 'failed', attemptId: flow.attemptId };
      const current = generation;
      const result = (async () => {
        let lost = false;
        // 코드는 한 번만 보낸다. 응답을 잃으면 조회로만 확인한다
        try { await api.completePgMock({ transactionId: flow.transactionId, state: flow.state, code: parts.code, verifier: flow.verifier }); }
        catch { lost = true; }
        return confirm(flow.orderId, flow.attemptId, lost);
      })();
      exchange = result;
      try { const value = await result; return current === generation ? value : undefined; } finally { exchange = undefined; }
    },
    async reconcile(orderId: string, attemptId: string): Promise<PgMockResult> {
      await api.reconcilePgMock(orderId, attemptId);
      return confirm(orderId, attemptId, false);
    },
    cancel,
    invalidate() { generation += 1; clear(); },
  };
}
export type PgMockFlow = ReturnType<typeof createPgMockFlow>;
