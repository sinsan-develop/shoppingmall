import type { PoolClient } from 'pg';

export type PaymentAttemptRow = {
  id: string; checkoutOrderId: string; provider: 'mock' | 'no_charge';
  providerOrderId: string; requestedWon: number; status: 'PENDING' | 'APPROVED' | 'DECLINED' | 'REVIEW_REQUIRED';
  requestFingerprint: string;
};
export type PaymentAttemptView = { id: string; status: PaymentAttemptRow['status']; amountWon: number };
export type PaymentEventView = {
  id: string; processingStatus: 'PENDING_PROCESSING' | 'APPLIED' | 'REVIEW_REQUIRED';
};

export async function findAttemptByKey(client: PoolClient, orderId: string,
  key: string): Promise<PaymentAttemptRow | null> {
  const found = await client.query<PaymentAttemptRow>(`SELECT id,
    checkout_order_id AS "checkoutOrderId",provider,provider_order_id AS "providerOrderId",
    requested_won AS "requestedWon",status,request_fingerprint AS "requestFingerprint"
    FROM payment_attempts WHERE checkout_order_id=$1 AND idempotency_key=$2`, [orderId, key]);
  return found.rows[0] ?? null;
}

export async function findAttemptForUpdate(client: PoolClient,
  attemptId: string): Promise<PaymentAttemptRow | null> {
  const found = await client.query<PaymentAttemptRow>(`SELECT id,
    checkout_order_id AS "checkoutOrderId",provider,provider_order_id AS "providerOrderId",
    requested_won AS "requestedWon",status,request_fingerprint AS "requestFingerprint"
    FROM payment_attempts WHERE id=$1 FOR UPDATE`, [attemptId]);
  return found.rows[0] ?? null;
}

/** A sale stop cancels the hold but keeps the order; its payment could only end in review. */
export async function reservationCancelled(client: PoolClient, orderId: string): Promise<boolean> {
  const held = await client.query<{ status: string }>(`SELECT h.status FROM checkout_reservations h
    JOIN checkout_orders o ON o.reservation_id=h.id WHERE o.id=$1`, [orderId]);
  return held.rows[0]?.status === 'CANCELLED';
}

export async function insertAttempt(client: PoolClient, input: {
  orderId: string; provider: PaymentAttemptRow['provider']; providerOrderId: string;
  requestedWon: number; idempotencyKey: string; requestFingerprint: string;
}): Promise<PaymentAttemptView> {
  const result = await client.query<{ id: string }>(`INSERT INTO payment_attempts
    (checkout_order_id,provider,provider_order_id,requested_won,idempotency_key,request_fingerprint)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
  [input.orderId, input.provider, input.providerOrderId, input.requestedWon,
    input.idempotencyKey, input.requestFingerprint]);
  return { id: result.rows[0].id, status: 'PENDING', amountWon: input.requestedWon };
}

export async function findOwnedAttempt(client: PoolClient, accountId: string,
  orderId: string, attemptId: string): Promise<PaymentAttemptView | null> {
  const found = await client.query<{ id: string; status: PaymentAttemptRow['status']; amountWon: number }>(
    `SELECT a.id,a.status,a.requested_won AS "amountWon"
     FROM payment_attempts a JOIN checkout_orders o ON o.id=a.checkout_order_id
     WHERE a.id=$1 AND a.checkout_order_id=$2 AND o.account_id=$3`,
  [attemptId, orderId, accountId]);
  return found.rows[0] ?? null;
}

export async function findEventByProviderKey(client: PoolClient,
  provider: string, eventId: string): Promise<(PaymentEventView & {
    paymentAttemptId: string; eventFingerprint: string;
  }) | null> {
  const found = await client.query<PaymentEventView & {
    paymentAttemptId: string; eventFingerprint: string;
  }>(`SELECT id,processing_status AS "processingStatus",
    payment_attempt_id AS "paymentAttemptId",event_fingerprint AS "eventFingerprint"
    FROM payment_events WHERE provider=$1 AND provider_event_id=$2`, [provider, eventId]);
  return found.rows[0] ?? null;
}

export async function insertEventConflict(client: PoolClient, input: {
  originalEventId: string; incomingAttemptId: string; incomingFingerprint: string;
  reason: 'FINGERPRINT_MISMATCH' | 'ATTEMPT_MISMATCH';
}): Promise<void> {
  await client.query(`INSERT INTO payment_event_conflicts
    (original_event_id,incoming_attempt_id,incoming_fingerprint,reason)
    VALUES ($1,$2,$3,$4)`, [input.originalEventId, input.incomingAttemptId,
    input.incomingFingerprint, input.reason]);
}
