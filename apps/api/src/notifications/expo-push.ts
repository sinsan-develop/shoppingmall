import type { PushConfig, PushMessage } from './push-config.js';

export type PushTicket = { kind: 'ticket'; id: string } | { kind: 'failed' | 'retry'; errorCode: string };
export type PushSendResult = { kind: 'answered'; tickets: PushTicket[] } |
  { kind: 'transient' | 'permanent'; errorCode: string };
type Send = (url: string, init: RequestInit) => Promise<Response>;

// Provider text can repeat the token; only these known codes are ever stored.
const codes: Record<string, string> = { DeviceNotRegistered: 'DEVICE_NOT_REGISTERED', MessageTooBig: 'MESSAGE_TOO_BIG',
  MessageRateExceeded: 'MESSAGE_RATE_EXCEEDED', MismatchSenderId: 'MISMATCH_SENDER_ID',
  InvalidCredentials: 'INVALID_CREDENTIALS' };
type Item = { status?: unknown; id?: unknown; details?: { error?: unknown } | null } | null;
const errorCode = (item: Item) => {
  const code = item?.details?.error;
  return typeof code === 'string' && Object.hasOwn(codes, code) ? codes[code] : 'PUSH_REJECTED';
};

async function post(config: PushConfig, path: string, body: unknown, send: Send): Promise<{ data: unknown } |
  { kind: 'transient' | 'permanent'; errorCode: string }> {
  let response: Response;
  let text: string;
  try {
    // A redirect would carry the access token elsewhere.
    response = await send(`${config.origin}/--/api/v2/push/${path}`, { method: 'POST', redirect: 'error',
      signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json', 'content-type': 'application/json',
        authorization: `Bearer ${config.accessToken}` }, body: JSON.stringify(body) });
    text = await response.text();
  } catch { return { kind: 'transient', errorCode: 'PUSH_UNAVAILABLE' }; }
  if (response.status === 429) return { kind: 'transient', errorCode: 'PUSH_RATE_LIMITED' };
  if (response.status >= 500) return { kind: 'transient', errorCode: 'PUSH_UNAVAILABLE' };
  if (!response.ok) return { kind: 'permanent', errorCode: 'PUSH_REQUEST_REJECTED' };
  try { return { data: (JSON.parse(text) as { data?: unknown } | null)?.data }; }
  catch { return { data: undefined }; }
}

export async function sendExpoMessages(config: PushConfig, messages: PushMessage[], send: Send = fetch): Promise<PushSendResult> {
  const result = await post(config, 'send', messages, send);
  if (!('data' in result)) return result;
  const tickets = Array.isArray(result.data) ? (result.data as Item[]).map((item): PushTicket | null => {
    if (item?.status === 'ok') return typeof item.id === 'string' && /^[\w-]{1,100}$/.test(item.id) ? { kind: 'ticket', id: item.id } : null;
    if (item?.status !== 'error') return null;
    const code = errorCode(item);
    return { kind: code === 'MESSAGE_RATE_EXCEEDED' ? 'retry' : 'failed', errorCode: code };
  }) : [];
  if (tickets.length !== messages.length || tickets.some((ticket) => !ticket))
    return { kind: 'transient', errorCode: 'PUSH_BAD_RESPONSE' };
  return { kind: 'answered', tickets: tickets as PushTicket[] };
}

/** null value: accepted by the device's push service, which is still not proof that a person saw it. */
export async function fetchExpoReceipts(config: PushConfig, ids: string[], send: Send = fetch): Promise<Map<string, string | null> | null> {
  const result = await post(config, 'getReceipts', { ids }, send);
  if (!('data' in result) || !result.data || typeof result.data !== 'object') return null;
  const data = result.data as Record<string, Item>;
  return new Map(ids.filter((id) => Object.hasOwn(data, id) && ['ok', 'error'].includes(String(data[id]?.status)))
    .map((id) => [id, data[id]?.status === 'ok' ? null : errorCode(data[id])]));
}
