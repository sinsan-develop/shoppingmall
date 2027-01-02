import { customerLoginText } from './customer-login-text';

const proof = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class PgMockHttpError extends Error {
  constructor(public readonly status: number, public readonly detail: { status?: string; expiresAt?: string; attemptId?: string; reason?: string } = {}) { super('PG 모의 결제 요청 실패'); }
}
export type PgMockKind = 'paid' | 'declined' | 'pending' | 'review' | 'cancelled' | 'failed' | 'unconfirmed';
export type PgMockOrder = { id: string; status: string };
export type PgMockResult = { kind: PgMockKind; attemptId?: string; order?: PgMockOrder };
export type PgMockReturn = { transactionId: string; state: string; code?: string; error?: string };
type Attempt = { id: string; status: string; amountWon: number };
type Values = Record<string, string>;
const retry = () => new Error('결제창 결과를 확인하지 못했습니다. 다시 시작해 주세요');

export function pgMockText(kind: PgMockKind): string {
  return { paid: 'PG 모의 결제 승인과 주문 확정을 확인했습니다', declined: 'PG 모의 결제가 거절됐습니다. 다시 결제할 수 있습니다',
    pending: 'PG 모의 결제가 아직 확인되지 않았습니다. 주문은 결제 대기 상태입니다', review: '결제 결과에 확인이 필요합니다. 결제 완료로 처리되지 않았습니다',
    cancelled: 'PG 모의 결제를 취소했습니다. 주문은 결제 대기 상태입니다', failed: '모의 결제창에서 실패했습니다. 다시 결제할 수 있습니다',
    unconfirmed: '결제 처리 결과를 확인하지 못했습니다. 서버 처리 재확인을 눌러 주세요' }[kind];
}

function fragment(url: string, origin: string, path: string, allowed: string[]): Values {
  const value = new URL(url);
  if (value.origin !== origin || value.pathname !== path || value.search || value.username || value.password) throw retry();
  const result: Values = {};
  for (const [name, item] of new URLSearchParams(value.hash.slice(1))) {
    if (!allowed.includes(name) || Object.hasOwn(result, name)) throw retry();
    result[name] = item;
  }
  return result;
}
function checkedReturn(value: unknown): PgMockReturn {
  if (!value || typeof value !== 'object') throw retry();
  const data = value as Values;
  if (Object.keys(data).length !== 3 || !proof.test(data.transactionId) || !proof.test(data.state) ||
      !(proof.test(data.code ?? '') || ['cancelled', 'mock_failed'].includes(data.error))) throw retry();
  return data as PgMockReturn;
}
export function parsePgMockReturn(url: string, origin: string): PgMockReturn {
  return checkedReturn(fragment(url, origin, '/payments/pg-mock/return', ['transactionId', 'state', 'code', 'error']));
}
export function parsePgMockAuthorize(url: string, origin: string) {
  const { transactionId, decisionTicket } = fragment(url, origin, '/payments/pg-mock/authorize', ['transactionId', 'decisionTicket']);
  if (!proof.test(transactionId) || !proof.test(decisionTicket)) throw retry();
  return { transactionId, decisionTicket };
}

const encode = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/** One payment window at a time. Proofs stay in memory; only re-read server state decides the result. */
export function createPgMockClient(config: { webOrigin: string; randomBytes: () => Uint8Array; createKey: () => string;
  digest: (value: string) => Promise<Uint8Array>;
  send: (path: string, options?: { body?: unknown; requestId?: string }) => Promise<unknown> }) {
  type Draft = { orderId: string; requestId: string; state: string; verifier: string };
  let generation = 0; let busy = false; let draft: Draft | undefined;
  let pending: Draft & { transactionId: string; attemptId: string; expires: number } | undefined;
  const clear = () => { pending = undefined; draft = undefined; };

  async function confirm(orderId: string, attemptId: string, lost: boolean): Promise<PgMockResult> {
    try {
      const path = `/customer/checkout/orders/${encodeURIComponent(orderId)}`;
      const attempt = await config.send(`${path}/payment-attempts/${encodeURIComponent(attemptId)}`) as Attempt;
      const order = await config.send(path) as PgMockOrder;
      const kind = attempt.status === 'APPROVED' ? order.status === 'PAID' ? 'paid' : 'unconfirmed' :
        attempt.status === 'DECLINED' ? 'declined' : attempt.status === 'REVIEW_REQUIRED' ? 'review' : lost ? 'unconfirmed' : 'pending';
      return { kind, attemptId, order };
    } catch { return { kind: 'unconfirmed', attemptId }; }
  }

  return {
    async start(orderId: string): Promise<{ kind: 'ready'; authorizeUrl: string; amountWon: number } | PgMockResult> {
      if (pending && pending.expires <= Date.now()) clear();
      if (busy || pending) throw new Error('진행 중인 결제창을 먼저 마치거나 취소해 주세요');
      busy = true; const current = ++generation;
      try {
        if (draft?.orderId !== orderId) draft = { orderId, requestId: config.createKey(), state: encode(config.randomBytes()), verifier: encode(config.randomBytes()) };
        const own = draft;
        const result = await config.send('/payments/pg-mock/start', { requestId: own.requestId, body: { client: 'web', orderId,
          state: own.state, challenge: encode(await config.digest(own.verifier)), method: 'S256' } }) as
          { transactionId: string; attempt: Attempt; authorizeUrl: string; expiresAt: string; mockOnly: boolean };
        const { transactionId } = parsePgMockAuthorize(result.authorizeUrl, config.webOrigin); const expires = Date.parse(result.expiresAt);
        if (current !== generation || result.mockOnly !== true || transactionId !== result.transactionId || !uuid.test(result.attempt?.id) || !Number.isFinite(expires)) throw retry();
        // 이 기기의 시계가 서버와 달라도 정상 응답을 버리지 않고, 기다리는 시간만 제한한다
        pending = { ...own, transactionId, attemptId: result.attempt.id, expires: Date.now() + 300_000 };
        return { kind: 'ready', authorizeUrl: result.authorizeUrl, amountWon: result.attempt.amountWon };
      } catch (error) {
        if (!(error instanceof PgMockHttpError)) throw new Error('결제창을 열지 못했습니다. 같은 버튼으로 다시 확인해 주세요');
        const { status, expiresAt, attemptId, reason } = error.detail;
        if (error.status === 409 && status === 'transaction_active')
          throw new Error(`이전 결제창이 아직 열려 있습니다. ${new Date(expiresAt ?? '').toLocaleTimeString('ko-KR')} 이후 다시 시작해 주세요`);
        if (error.status >= 500) throw new Error('결제창을 열지 못했습니다. 같은 버튼으로 다시 확인해 주세요');
        draft = undefined;
        if (error.status === 409 && status === 'reconcile_required' && attemptId) return { kind: 'unconfirmed', attemptId };
        throw new Error(error.status === 401 || error.status === 403 ? customerLoginText : error.status === 429 ? '결제 시도가 많습니다. 잠시 후 다시 시작해 주세요' :
          error.status === 404 ? '이 주문은 PG 모의 결제를 사용할 수 없습니다' :
          error.status === 409 && reason === 'Reservation cancelled' ? '재고 예약이 취소되어 결제할 수 없습니다. 장바구니를 다시 확인해 주세요' : '주문·결제 상태가 변경됐습니다. 본인 주문을 다시 확인해 주세요');
      } finally { busy = false; }
    },
    /** Returns undefined when the customer has moved on while the server was answering. */
    async accept(value: unknown): Promise<PgMockResult | undefined> {
      const data = checkedReturn(value); const flow = pending;
      if (!flow || busy || flow.expires <= Date.now() || data.transactionId !== flow.transactionId || data.state !== flow.state) throw retry();
      clear();
      if (data.error) return { kind: data.error === 'cancelled' ? 'cancelled' : 'failed', attemptId: flow.attemptId };
      busy = true; const current = generation; let lost = false;
      try {
        // 코드는 한 번만 보낸다. 응답을 잃으면 조회로만 확인한다
        try { await config.send('/payments/pg-mock/complete', { body: { transactionId: flow.transactionId, state: flow.state, code: data.code, verifier: flow.verifier } }); }
        catch { lost = true; }
        const result = await confirm(flow.orderId, flow.attemptId, lost);
        return current === generation ? result : undefined;
      } finally { busy = false; }
    },
    async reconcile(orderId: string, attemptId: string): Promise<PgMockResult> {
      await config.send('/payments/pg-mock/reconcile', { body: { orderId, attemptId } });
      return confirm(orderId, attemptId, false);
    },
    async cancel(): Promise<void> {
      const flow = pending;
      if (flow && flow.expires > Date.now()) {
        try { await config.send('/payments/pg-mock/cancel', { body: { transactionId: flow.transactionId, state: flow.state, verifier: flow.verifier } }); }
        // 서버가 이미 닫은 거래면 이 화면의 증명만 버린다
        catch (error) { if (!(error instanceof PgMockHttpError) || error.status >= 500) throw error; }
      }
      if (pending === flow) clear();
    },
    invalidate() { generation += 1; clear(); },
  };
}
