import type { Pool, PoolClient } from 'pg';
import { isNotificationSourceValid } from './event-queue.js';
import { fetchExpoReceipts, sendExpoMessages } from './expo-push.js';
import { livePushDevice } from './live-devices.js';
import { openPushToken, pushMessage, type PushConfig } from './push-config.js';
import { restockFailureCode } from './restock-eligibility.js';
import { claimNextNotificationJob, completeNotificationJob, recoverExpiredNotificationJob,
  type NotificationClaim } from './worker.js';

type Target = { deliveryId: string; deviceId: string; sealed: string };
type Outcome = Parameters<typeof completeNotificationJob>[2];
type Dependencies = { sourceValid?: typeof isNotificationSourceValid };
const receiptDelayMs = 15 * 60_000;
const receiptLimitMs = 24 * 60 * 60_000;

async function transaction<T>(pool: Pick<Pool, 'connect'>, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

/** The notice has already left, so a brief database failure must not lose its ticket and cause a second send. */
async function record(pool: Pick<Pool, 'connect'>, work: (client: PoolClient) => Promise<void>): Promise<void> {
  for (let left = 4; ; left -= 1) {
    try { await transaction(pool, work); return; }
    catch (error) {
      if (!left) throw error;
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
    }
  }
}

/** Ended sessions lose their stored token; exhausted jobs leave no delivery waiting. */
async function sweep(client: PoolClient, now: Date) {
  // A device in use by a registration is left for the next tick instead of being waited for.
  await client.query(`UPDATE push_devices SET status='disabled',token_ciphertext=NULL,disabled_at=clock_timestamp(),
    disabled_reason='SESSION_ENDED' WHERE id IN (SELECT d.id FROM push_devices d
      WHERE d.status='active' AND NOT (${livePushDevice}) FOR NO KEY UPDATE OF d SKIP LOCKED)`);
  await client.query(`UPDATE push_deliveries p SET status='FAILED',error_code='PUSH_RETRY_EXHAUSTED',finished_at=$1
    FROM notification_jobs j WHERE j.id=p.job_id AND j.status='FAILED' AND p.status='PENDING'`, [now]);
}

/** Devices are locked in ID order, as a registration does. */
async function disableDevices(client: PoolClient, deviceIds: string[]) {
  for (const id of deviceIds.sort()) await client.query(`UPDATE push_devices SET status='disabled',
    token_ciphertext=NULL,disabled_at=clock_timestamp(),disabled_reason='DEVICE_NOT_REGISTERED'
    WHERE id=$1 AND status='active'`, [id]);
}

/** Everything the customer can change is read again here, right before the request leaves. */
async function prepare(client: PoolClient, claim: NotificationClaim, sourceValid: typeof isNotificationSourceValid):
Promise<{ outcome: Outcome } | { targets: Target[] }> {
  const failed = (errorCode: string) => ({ outcome: { kind: 'permanent_failure' as const, errorCode } });
  if (!await sourceValid(client, { kind: claim.kind as Parameters<typeof isNotificationSourceValid>[1]['kind'],
    sourceEventId: claim.sourceEventId, accountId: claim.accountId,
    subscriptionId: claim.restockSubscriptionId ?? undefined })) return failed('SOURCE_EVENT_INVALID');
  if (claim.kind === 'restock_available') {
    const code = await restockFailureCode(client, claim);
    if (code) return failed(code);
  }
  const consent = await client.query('SELECT 1 FROM notification_preferences WHERE account_id=$1 AND push', [claim.accountId]);
  if (!consent.rows[0]) return failed('PUSH_CONSENT_OFF');
  await client.query(`INSERT INTO push_deliveries(job_id,device_id)
    SELECT $1,d.id FROM push_devices d WHERE d.account_id=$2 AND ${livePushDevice}
    ORDER BY d.id ON CONFLICT (job_id,device_id) DO NOTHING`, [claim.jobId, claim.accountId]);
  const targets = (await client.query<Target>(`SELECT p.id AS "deliveryId",d.id AS "deviceId",d.token_ciphertext AS sealed
    FROM push_deliveries p JOIN push_devices d ON d.id=p.device_id
    WHERE p.job_id=$1 AND p.status='PENDING' AND ${livePushDevice} ORDER BY p.id LIMIT 100`, [claim.jobId])).rows;
  if (targets.length) return { targets };
  const reached = await client.query('SELECT 1 FROM push_deliveries WHERE job_id=$1 AND ticket_id IS NOT NULL LIMIT 1', [claim.jobId]);
  return reached.rows[0] ? { outcome: { kind: 'success' } } : failed('PUSH_NO_DEVICE');
}

async function sendNext(pool: Pick<Pool, 'connect'>, config: PushConfig, now: Date,
  sourceValid: typeof isNotificationSourceValid): Promise<boolean> {
  const claim = await transaction(pool, async (client) => {
    await sweep(client, now);
    await recoverExpiredNotificationJob(client, now, 'push');
    return claimNextNotificationJob(client, now, 'push');
  });
  if (!claim) return false;
  const plan = await transaction(pool, (client) => prepare(client, claim, sourceValid));
  if ('outcome' in plan) {
    await transaction(pool, (client) => completeNotificationJob(client, claim, plan.outcome, now));
    return true;
  }
  // No transaction stays open while waiting for the provider.
  const readable: Target[] = [];
  const messages: ReturnType<typeof pushMessage>[] = [];
  const unreadable: string[] = [];
  for (const target of plan.targets) {
    try {
      messages.push(pushMessage(claim.kind, openPushToken(config.key, claim.accountId, target.sealed)));
      readable.push(target);
    } catch { unreadable.push(target.deliveryId); }
  }
  // A token sealed with another key must not block the customer's other devices.
  const result = readable.length ? await sendExpoMessages(config, messages)
    : { kind: 'permanent' as const, errorCode: 'PUSH_TOKEN_UNREADABLE' };
  await record(pool, async (client) => {
    let outcome: Outcome;
    if (unreadable.length) await client.query(`UPDATE push_deliveries SET status='FAILED',
      error_code='PUSH_TOKEN_UNREADABLE',finished_at=$2 WHERE id=ANY($1::uuid[]) AND status='PENDING'`, [unreadable, now]);
    if (result.kind !== 'answered') {
      outcome = { kind: result.kind === 'transient' ? 'transient_failure' : 'permanent_failure', errorCode: result.errorCode };
    } else {
      const unregistered: string[] = [];
      for (const [index, ticket] of result.tickets.entries()) {
        const { deliveryId, deviceId } = readable[index];
        if (ticket.kind === 'ticket') await client.query(`UPDATE push_deliveries SET status='TICKETED',ticket_id=$2,
          ticketed_at=$3,next_receipt_at=$4 WHERE id=$1 AND status='PENDING'`,
        [deliveryId, ticket.id, now, new Date(now.getTime() + receiptDelayMs)]);
        else if (ticket.kind === 'failed') await client.query(`UPDATE push_deliveries SET status='FAILED',error_code=$2,
          finished_at=$3 WHERE id=$1 AND status='PENDING'`, [deliveryId, ticket.errorCode, now]);
        if (ticket.kind === 'failed' && ticket.errorCode === 'DEVICE_NOT_REGISTERED') unregistered.push(deviceId);
      }
      await disableDevices(client, unregistered);
      const retry = result.tickets.find((ticket) => ticket.kind === 'retry');
      const rejected = result.tickets.find((ticket) => ticket.kind === 'failed');
      const reached = (await client.query('SELECT 1 FROM push_deliveries WHERE job_id=$1 AND ticket_id IS NOT NULL LIMIT 1',
        [claim.jobId])).rows[0];
      if (retry?.kind === 'retry') outcome = { kind: 'transient_failure', errorCode: retry.errorCode };
      else if (reached) outcome = { kind: 'success' };
      else outcome = { kind: 'permanent_failure', errorCode: rejected?.kind === 'failed' ? rejected.errorCode : 'PUSH_REJECTED' };
    }
    await completeNotificationJob(client, claim, outcome, now);
    await sweep(client, now);
  });
  return true;
}

async function checkReceipts(pool: Pick<Pool, 'connect'>, config: PushConfig, now: Date): Promise<boolean> {
  // Moving the next check forward first keeps a second worker off the same tickets.
  const due = await transaction(pool, async (client) => (await client.query<{ id: string; deviceId: string;
    ticketId: string; ticketedAt: Date }>(`UPDATE push_deliveries SET next_receipt_at=$2 WHERE id IN (
      SELECT id FROM push_deliveries WHERE status='TICKETED' AND next_receipt_at<=$1
      ORDER BY next_receipt_at,id FOR UPDATE SKIP LOCKED LIMIT 100)
    RETURNING id,device_id AS "deviceId",ticket_id AS "ticketId",ticketed_at AS "ticketedAt"`,
  [now, new Date(now.getTime() + receiptDelayMs)])).rows);
  if (!due.length) return false;
  const receipts = await fetchExpoReceipts(config, due.map((item) => item.ticketId));
  await transaction(pool, async (client) => {
    const close = (id: string, status: string, code: string | null) => client.query(`UPDATE push_deliveries SET status=$2,
      error_code=$3,next_receipt_at=NULL,finished_at=$4 WHERE id=$1 AND status='TICKETED'`, [id, status, code, now]);
    const unregistered: string[] = [];
    for (const item of due) {
      const code = receipts?.get(item.ticketId);
      if (code === null) await close(item.id, 'RECEIPT_OK', null);
      else if (code) {
        await close(item.id, 'FAILED', code);
        if (code === 'DEVICE_NOT_REGISTERED') unregistered.push(item.deviceId);
      } else if (now.getTime() - item.ticketedAt.getTime() >= receiptLimitMs) await close(item.id, 'UNKNOWN', 'RECEIPT_EXPIRED');
    }
    await disableDevices(client, unregistered);
  });
  return true;
}

/** One notice and one receipt batch. A ticket or receipt never means that a person saw the notice. */
export async function processPushTick(pool: Pick<Pool, 'connect'>, config: PushConfig, now: Date,
  { sourceValid = isNotificationSourceValid }: Dependencies = {}): Promise<{ sent: boolean; checked: boolean }> {
  return { sent: await sendNext(pool, config, now, sourceValid), checked: await checkReceipts(pool, config, now) };
}

export function startPushLoop(pool: Pick<Pool, 'connect'>, config: PushConfig) {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void processPushTick(pool, config, new Date())
      .catch(() => { console.error('Push worker failed'); })
      .finally(() => { running = false; });
  }, 2000);
  timer.unref();
  return () => clearInterval(timer);
}
