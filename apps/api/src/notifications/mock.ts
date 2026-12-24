import type { PoolClient } from 'pg';
import { claimNextNotificationJob,completeNotificationJob,
  recoverExpiredNotificationJob } from './worker.js';
import { isNotificationSourceValid } from './event-queue.js';
import { restockFailureCode } from './restock-eligibility.js';

type MockEnv = { APP_ENV?:string;NODE_ENV?:string;API_HOST?:string;
  NOTIFICATION_MODE?:string };
type MockOutcome = 'success' | 'transient_failure' | 'permanent_failure';

/** Never use mock success to imply that an SMS, email or push reached a person. */
export function resolveMockNotificationMode(env: MockEnv): 'disabled' | 'mock' {
  const mode = env.NOTIFICATION_MODE ?? 'disabled';
  if (mode === 'disabled') return 'disabled';
  if (mode === 'mock' && env.APP_ENV === 'development' && env.NODE_ENV !== 'production' &&
      ['127.0.0.1','::1','localhost'].includes(env.API_HOST ?? '127.0.0.1')) return 'mock';
  throw new Error('Notification mode unavailable');
}

/** Explicit QA invocation only; caller owns one transaction across claim and completion.
 * No provider call, contact lookup or automatic scheduler. */
export async function runMockNotificationOnce(client: PoolClient,now: Date,
  env: MockEnv,outcome: MockOutcome = 'success'): Promise<{ processed:boolean }> {
  if (resolveMockNotificationMode(env) === 'disabled') return { processed:false };
  if (!['success','transient_failure','permanent_failure'].includes(outcome))
    throw new Error('Invalid mock notification outcome');
  await recoverExpiredNotificationJob(client,now);
  const claim = await claimNextNotificationJob(client,now);
  if (!claim) return { processed:false };
  if (!await isNotificationSourceValid(client,{
    kind:claim.kind as Parameters<typeof isNotificationSourceValid>[1]['kind'],
    sourceEventId:claim.sourceEventId,accountId:claim.accountId,
    subscriptionId:claim.restockSubscriptionId ?? undefined,
  })) return { processed:await completeNotificationJob(client,claim,
    { kind:'permanent_failure',errorCode:'SOURCE_EVENT_INVALID' },now) };
  let selected = outcome;
  let failureCode: string | null = null;
  if (claim.kind === 'restock_available') {
    failureCode = await restockFailureCode(client,claim);
    if (failureCode) selected = 'permanent_failure';
  }
  const result = selected === 'success' ? { kind:'success' as const } : {
    kind:selected,
    errorCode:selected === 'transient_failure' ? 'MOCK_TRANSIENT' :
      failureCode ?? 'MOCK_PERMANENT',
  };
  return { processed:await completeNotificationJob(client,claim,result,now) };
}
