import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { LocalOutcome } from './adapter.js';
import type { PaymentAttemptView } from './repository.js';

export class PgMockError extends Error {
  constructor(public readonly status: number, public readonly detail: Record<string, string> =
    { status: status === 409 ? 'pg_mock_conflict' : 'pg_mock_unavailable' }) { super('PG mock unavailable'); }
}
export type PgMockActor = { accountId: string; sessionHash: string };
export type PreparedAttempt = { attempt: PaymentAttemptView; providerOrderId: string };
export type PgMockFlow = PgMockActor & PreparedAttempt & {
  client: 'web' | 'android'; orderId: string; requestId: string; state: string; challenge: string;
  ticketHash: Buffer; codeHash?: Buffer; codeExpires?: number; expires: number; outcome?: LocalOutcome;
  status: 'STARTED' | 'DECIDED' | 'EXCHANGING' | 'CONSUMED' | 'CANCELLED' | 'FAILED';
};

export const pgMockUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const proof = /^[A-Za-z0-9_-]{43}$/;
const lifetime = 300_000;
const hash = (value: string) => createHash('sha256').update(value).digest();
const same = (value: string, digest: Buffer) => timingSafeEqual(hash(value), digest);

export function pgMockBody<K extends string>(input: unknown, keys: readonly K[]): Record<K, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PgMockError(400);
  const body = input as Record<string, unknown>;
  if (Object.keys(body).length !== keys.length || keys.some((name) => typeof body[name] !== 'string'))
    throw new PgMockError(400);
  return body as Record<K, string>;
}

/** Development simulator of one PG window. It holds the choice; the existing processor decides the order. */
export class PgMockRegistry {
  private readonly flows = new Map<string, PgMockFlow>();
  private readonly starting = new Set<string>();
  private readonly rate = new Map<string, { count: number; expires: number }>();
  private readonly now: () => number;
  constructor(private readonly config: { webOrigin: string; now?: () => number }) { this.now = config.now ?? Date.now; }

  private live(flow: PgMockFlow) {
    return flow.status === 'EXCHANGING' || (['STARTED', 'DECIDED'].includes(flow.status) && flow.expires > this.now());
  }

  /** Unknown, expired, foreign and wrongly proven transactions look the same. */
  private own(id: string, state: string, verifier: string, actor: PgMockActor) {
    const flow = this.flows.get(id);
    if (!flow || flow.accountId !== actor.accountId || flow.sessionHash !== actor.sessionHash ||
        !proof.test(state) || !proof.test(verifier) || !same(state, hash(flow.state)) ||
        !same(hash(verifier).toString('base64url'), hash(flow.challenge))) throw new PgMockError(409);
    return flow;
  }

  private ready(id: string, flow: PgMockFlow, ticket: string) {
    const authorize = new URL('/payments/pg-mock/authorize', this.config.webOrigin);
    authorize.hash = new URLSearchParams({ transactionId: id, decisionTicket: ticket }).toString();
    return { status: 'ready' as const, transactionId: id, attempt: flow.attempt, authorizeUrl: authorize.href,
      expiresAt: new Date(flow.expires).toISOString(), mockOnly: true as const };
  }

  async start(input: unknown, actor: PgMockActor & { requestId: string }, prepare: (orderId: string) => Promise<PreparedAttempt>) {
    const { client, orderId, state, challenge, method } = pgMockBody(input, ['client', 'orderId', 'state', 'challenge', 'method']);
    if ((client !== 'web' && client !== 'android') || !pgMockUuid.test(orderId) || !proof.test(state) ||
        !proof.test(challenge) || method !== 'S256' || !pgMockUuid.test(actor.requestId)) throw new PgMockError(400);
    const now = this.now();
    for (const [id, flow] of this.flows) if (flow.expires <= now && flow.status !== 'EXCHANGING') this.flows.delete(id);
    for (const [id, bucket] of this.rate) if (bucket.expires <= now) this.rate.delete(id);
    const bucket = this.rate.get(actor.accountId) ?? { count: 0, expires: now + lifetime };
    if (bucket.count >= 10 || this.flows.size + this.starting.size >= 1000) throw new PgMockError(429);
    bucket.count += 1; this.rate.set(actor.accountId, bucket);

    const slot = orderId.toLowerCase();
    const ticket = randomBytes(32).toString('base64url');
    const active = [...this.flows].find(([, flow]) => flow.orderId === slot && this.live(flow));
    if (active) {
      const [id, flow] = active;
      if (flow.status !== 'STARTED' || flow.accountId !== actor.accountId || flow.sessionHash !== actor.sessionHash ||
          flow.requestId !== actor.requestId || flow.client !== client || flow.state !== state || flow.challenge !== challenge)
        throw new PgMockError(409, { status: 'transaction_active', expiresAt: new Date(flow.expires).toISOString() });
      flow.ticketHash = hash(ticket);
      return this.ready(id, flow, ticket);
    }
    if (this.starting.has(slot)) throw new PgMockError(409);
    this.starting.add(slot);
    try {
      const prepared = await prepare(orderId);
      const id = randomBytes(32).toString('base64url');
      const flow: PgMockFlow = { accountId: actor.accountId, sessionHash: actor.sessionHash, requestId: actor.requestId, ...prepared,
        client, orderId: slot, state, challenge, ticketHash: hash(ticket), expires: this.now() + lifetime, status: 'STARTED' };
      this.flows.set(id, flow);
      return this.ready(id, flow, ticket);
    } finally { this.starting.delete(slot); }
  }

  decision(input: unknown) {
    const { transactionId, decisionTicket, outcome } = pgMockBody(input, ['transactionId', 'decisionTicket', 'outcome']);
    if (!['approve', 'decline', 'delay', 'cancel', 'fail'].includes(outcome)) throw new PgMockError(400);
    const flow = this.flows.get(transactionId);
    if (!flow || flow.status !== 'STARTED' || flow.expires <= this.now() || !same(decisionTicket, flow.ticketHash))
      throw new PgMockError(409);
    const values: Record<string, string> = { transactionId, state: flow.state };
    if (outcome === 'cancel' || outcome === 'fail') {
      flow.status = outcome === 'cancel' ? 'CANCELLED' : 'FAILED';
      values.error = outcome === 'cancel' ? 'cancelled' : 'mock_failed';
    } else {
      values.code = randomBytes(32).toString('base64url');
      flow.codeHash = hash(values.code); flow.codeExpires = Math.min(flow.expires, this.now() + 60_000);
      flow.outcome = outcome as LocalOutcome; flow.status = 'DECIDED';
    }
    const returned = new URL(flow.client === 'web' ? `${this.config.webOrigin}/payments/pg-mock/return` : 'owoolmall-dev://payments/pg-mock/return');
    returned.hash = new URLSearchParams(values).toString();
    return { returnUrl: returned.href, mockOnly: true as const };
  }

  async complete(input: unknown, actor: PgMockActor, settle: (flow: PgMockFlow) => Promise<PaymentAttemptView>) {
    const body = pgMockBody(input, ['transactionId', 'state', 'code', 'verifier']);
    const flow = this.own(body.transactionId, body.state, body.verifier, actor);
    if (flow.status !== 'DECIDED' || !flow.codeHash || (flow.codeExpires ?? 0) <= this.now() || !same(body.code, flow.codeHash))
      throw new PgMockError(409);
    flow.status = 'EXCHANGING';
    try {
      const attempt = await settle(flow);
      flow.status = 'CONSUMED';
      return { attempt, mockOnly: true as const };
    } catch (error) { flow.status = 'FAILED'; throw error; }
  }

  cancel(input: unknown, actor: PgMockActor) {
    const body = pgMockBody(input, ['transactionId', 'state', 'verifier']);
    const flow = this.own(body.transactionId, body.state, body.verifier, actor);
    if (!['STARTED', 'DECIDED', 'CANCELLED'].includes(flow.status)) throw new PgMockError(409);
    flow.status = 'CANCELLED';
    return { status: 'cancelled' as const, mockOnly: true as const };
  }
}
