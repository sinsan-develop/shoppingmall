import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

type PushEnv = Partial<Record<'PUSH_MODE' | 'PUSH_TOKEN_ENCRYPTION_KEY' | 'PUSH_ACCESS_TOKEN' | 'PUSH_API_ORIGIN' |
  'APP_ENV' | 'NODE_ENV' | 'NOTIFICATION_MODE', string>>;
export type PushConfig = { origin: string; accessToken: string; key: Buffer };
export type PushMessage = { to: string; title: string; body: string; channelId: string;
  data: { screen: 'orders' | 'engagement' } };

const unavailable = () => new Error('Push configuration unavailable');
const providerOrigin = 'https://exp.host';

/** Absent means registration is unavailable; a malformed key is a deployment error. */
export function readPushKey(env: PushEnv): Buffer | null {
  const value = env.PUSH_TOKEN_ENCRYPTION_KEY;
  if (value === undefined) return null;
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32 || key.toString('base64') !== value) throw unavailable();
  return key;
}

/** Off unless explicitly enabled. Only a loopback test provider may replace the real origin. */
export function resolvePushConfig(env: PushEnv): PushConfig | null {
  const key = readPushKey(env);
  const mode = env.PUSH_MODE ?? 'disabled';
  if (mode === 'disabled') return null;
  if (mode !== 'expo' || !key || !env.PUSH_ACCESS_TOKEN || !/^[\x21-\x7e]{1,500}$/.test(env.PUSH_ACCESS_TOKEN) ||
      env.NOTIFICATION_MODE === 'mock') throw unavailable();
  const origin = env.PUSH_API_ORIGIN ?? providerOrigin;
  if (origin !== providerOrigin && (env.APP_ENV !== 'development' || env.NODE_ENV === 'production' ||
      !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin))) throw unavailable();
  return { origin, accessToken: env.PUSH_ACCESS_TOKEN, key };
}

export function isExpoPushToken(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 250 &&
    /^(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\](?![\s\S])/.test(value);
}

/** The account is authenticated with the token, so a row copied to another account cannot be opened. */
export function sealPushToken(key: Buffer, accountId: string, token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(accountId));
  const text = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), text]
    .map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
}

export function openPushToken(key: Buffer, accountId: string, sealed: string): string {
  try {
    const [version, iv, tag, text] = sealed.split('.');
    if (version !== 'v1') throw unavailable();
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 })
      .setAAD(Buffer.from(accountId)).setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString('utf8');
  } catch { throw new Error('Push token unavailable'); }
}

/** Lock screens are visible to others, so no order, product or amount is included. */
export function pushMessage(kind: string, to: string): PushMessage {
  const orders = '주문·배송 소식이 있습니다. 앱에서 확인해 주세요.';
  const body = ({ order_submitted: orders, payment_approved: orders, payment_declined: orders, shipment_updated: orders,
    restock_available: '신청하신 재입고 소식이 있습니다. 앱에서 확인해 주세요.' } as Record<string, string>)[kind];
  if (!body) throw new Error('Invalid push message');
  return { to, title: '어울몰', body, channelId: 'owoolmall-notices',
    data: { screen: kind === 'restock_available' ? 'engagement' : 'orders' } };
}
