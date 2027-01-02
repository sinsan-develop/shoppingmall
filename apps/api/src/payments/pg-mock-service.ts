import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import { readToken } from '../auth/controller.js';
import { AuthRepository } from '../auth/repository.js';
import { DatabaseService } from '../db/service.js';
import { MockPaymentAdapter } from './mock-adapter.js';
import { assertPgMockBootConfig, assertPgMockRequest, attestPgMockDatabase, type PgMockBinding,
  type PgMockRequest } from './pg-mock-gate.js';
import { PgMockError, PgMockRegistry, pgMockBody, pgMockUuid, type PgMockFlow,
  type PreparedAttempt } from './pg-mock-registry.js';
import { processVerifiedPaymentEvent } from './processor.js';
import { findAttemptByKey, insertAttempt, reservationCancelled } from './repository.js';
import { getPaymentAttempt, recordVerifiedPaymentEvent } from './service.js';

/** Keeps browser attempts apart from the plain mock ones that share the table. */
const fingerprint = createHash('sha256').update(JSON.stringify({ kind: 's7_pg_browser_mock_v1' })).digest('hex');

/** Create or reuse one PENDING attempt of an owned, payable order made only of registered products. */
async function prepareAttempt(pool: Pool, accountId: string, orderId: string, requestId: string,
  productIds: string[]): Promise<PreparedAttempt> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // NO KEY UPDATE: claim approval holds the order and then references this customer.
    await client.query('SELECT id FROM accounts WHERE id=$1 FOR NO KEY UPDATE', [accountId]);
    const order = (await client.query<{ payableWon: number; open: boolean; registered: boolean }>(`SELECT payable_won AS "payableWon",
      status='PENDING_PAYMENT' AND expires_at>clock_timestamp() AS open,
      NOT EXISTS (SELECT 1 FROM shipment_order_lines l JOIN shipment_orders s ON s.id=l.shipment_order_id
        WHERE s.checkout_order_id=checkout_orders.id AND l.product_id<>ALL($3::uuid[])) AS registered
      FROM checkout_orders WHERE id=$1 AND account_id=$2 FOR UPDATE`, [orderId, accountId, productIds])).rows[0];
    if (!order?.registered) throw new PgMockError(404);
    const waiting = (await client.query<{ id: string }>(`SELECT a.id FROM payment_attempts a
      JOIN payment_events e ON e.payment_attempt_id=a.id
      WHERE a.checkout_order_id=$1 AND a.request_fingerprint=$2 AND e.processing_status='PENDING_PROCESSING'
      ORDER BY e.received_at LIMIT 1`, [orderId, fingerprint])).rows[0];
    if (waiting) throw new PgMockError(409, { status: 'reconcile_required', attemptId: waiting.id });
    if (!order.open || order.payableWon < 1) throw new PgMockError(409);
    if (await reservationCancelled(client, orderId))
      throw new PgMockError(409, { status: 'pg_mock_conflict', reason: 'Reservation cancelled' });
    const prior = await findAttemptByKey(client, orderId, requestId);
    if (prior && (prior.requestFingerprint !== fingerprint || prior.status !== 'PENDING')) throw new PgMockError(409);
    const providerOrderId = prior?.providerOrderId ??
      new MockPaymentAdapter().start(orderId, order.payableWon).providerOrderId;
    const attempt = prior ? { id: prior.id, status: prior.status, amountWon: prior.requestedWon } :
      await insertAttempt(client, { orderId, provider: 'mock', providerOrderId, requestedWon: order.payableWon,
        idempotencyKey: requestId, requestFingerprint: fingerprint });
    await client.query('COMMIT');
    return { attempt, providerOrderId };
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

@Injectable()
export class PgMockService {
  private registry?: PgMockRegistry;
  private binding?: PgMockBinding;
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async initialize(): Promise<void> {
    this.registry = undefined; this.binding = undefined;
    if (assertPgMockBootConfig(process.env) === 'disabled') return;
    const pool = this.database.getPool();
    if (!pool) throw new PgMockError(503);
    this.binding = await attestPgMockDatabase(pool, process.env);
    this.registry = new PgMockRegistry({ webOrigin: process.env.WEB_ORIGIN! });
  }

  private ready(request: PgMockRequest) {
    assertPgMockRequest(request, process.env);
    const pool = this.database.getPool();
    if (!this.registry || !this.binding || !pool) throw new PgMockError(503);
    return { registry: this.registry, binding: this.binding, pool };
  }

  private async customer(request: PgMockRequest) {
    const ready = this.ready(request);
    const token = readToken(request.headers.cookie);
    const session = token ? await new AuthRepository(ready.pool).getSession(token) : undefined;
    if (!token || !session) throw new PgMockError(401);
    if (session.role !== 'customer' || !ready.binding.accountIds.includes(session.accountId)) throw new PgMockError(403);
    return { ...ready, actor: { accountId: session.accountId, sessionHash: createHash('sha256').update(token).digest('hex') } };
  }

  async start(input: unknown, request: PgMockRequest) {
    const { registry, binding, pool, actor } = await this.customer(request);
    const requestId = request.headers['idempotency-key'] ?? '';
    return registry.start(input, { ...actor, requestId },
      (orderId) => prepareAttempt(pool, actor.accountId, orderId, requestId, binding.productIds));
  }

  async decision(input: unknown, request: PgMockRequest) { return this.ready(request).registry.decision(input); }

  async cancel(input: unknown, request: PgMockRequest) {
    const { registry, actor } = await this.customer(request);
    return registry.cancel(input, actor);
  }

  async complete(input: unknown, request: PgMockRequest) {
    const { registry, pool, actor } = await this.customer(request);
    return registry.complete(input, actor, (flow) => this.settle(pool, flow));
  }

  /** Only the choice kept by the server is verified. Delay leaves the attempt untouched. */
  private async settle(pool: Pool, flow: PgMockFlow) {
    const verified = new MockPaymentAdapter().verify(flow.providerOrderId, flow.outcome!);
    if (verified) {
      const event = await recordVerifiedPaymentEvent(pool, flow.attempt.id, verified);
      await processVerifiedPaymentEvent(pool, event.id);
    }
    return this.view(pool, flow.accountId, flow.orderId, flow.attempt.id);
  }

  private async view(pool: Pool, accountId: string, orderId: string, attemptId: string) {
    const attempt = await getPaymentAttempt(pool, accountId, orderId, attemptId);
    if (!attempt) throw new PgMockError(404);
    return attempt;
  }

  /** Apply a result that was already verified and stored. It never creates one. */
  async reconcile(input: unknown, request: PgMockRequest) {
    const { pool, actor } = await this.customer(request);
    const { orderId, attemptId } = pgMockBody(input, ['orderId', 'attemptId']);
    if (!pgMockUuid.test(orderId) || !pgMockUuid.test(attemptId)) throw new PgMockError(400);
    const found = await pool.query<{ eventId: string | null }>(`SELECT e.id AS "eventId" FROM payment_attempts a
      JOIN checkout_orders o ON o.id=a.checkout_order_id
      LEFT JOIN payment_events e ON e.payment_attempt_id=a.id AND e.processing_status='PENDING_PROCESSING'
      WHERE a.id=$1 AND o.id=$2 AND o.account_id=$3 AND a.request_fingerprint=$4 ORDER BY e.received_at`,
    [attemptId, orderId, actor.accountId, fingerprint]);
    if (!found.rowCount) throw new PgMockError(404);
    for (const { eventId } of found.rows) if (eventId) await processVerifiedPaymentEvent(pool, eventId);
    return { attempt: await this.view(pool, actor.accountId, orderId, attemptId), mockOnly: true as const };
  }
}
