import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { isExpoPushToken, openPushToken, pushMessage, readPushKey, resolvePushConfig, sealPushToken,
} from '../src/notifications/push-config.ts';
import { fetchExpoReceipts, sendExpoMessages } from '../src/notifications/expo-push.ts';

const key = randomBytes(32);
const encoded = key.toString('base64');
const token = 'ExponentPushToken[test-only_abcdefghij]';
const account = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const dev = { PUSH_MODE: 'expo', PUSH_TOKEN_ENCRYPTION_KEY: encoded, PUSH_ACCESS_TOKEN: 'test-only-access',
  APP_ENV: 'development', PUSH_API_ORIGIN: 'http://127.0.0.1:9' };

test('a stored push token is unreadable without its key and account', () => {
  const sealed = sealPushToken(key, account, token);
  assert.ok(!sealed.includes('test-only_abcdefghij'));
  assert.notEqual(sealed, sealPushToken(key, account, token));
  assert.equal(openPushToken(key, account, sealed), token);
  assert.throws(() => openPushToken(randomBytes(32), account, sealed), /Push token unavailable/);
  assert.throws(() => openPushToken(key, other, sealed), /Push token unavailable/);
  assert.throws(() => openPushToken(key, account, `${sealed.slice(0, -4)}AAAA`), /Push token unavailable/);
  assert.throws(() => openPushToken(key, account, 'plain'), /Push token unavailable/);
});

test('only a complete 32 byte key enables registration', () => {
  assert.equal(readPushKey({}), null);
  assert.deepEqual(readPushKey({ PUSH_TOKEN_ENCRYPTION_KEY: encoded }), key);
  for (const value of ['', 'short', randomBytes(16).toString('base64'), `${encoded}!!`])
    assert.throws(() => readPushKey({ PUSH_TOKEN_ENCRYPTION_KEY: value }), /Push configuration unavailable/);
});

test('only Expo shaped tokens are accepted', () => {
  assert.equal(isExpoPushToken(token), true);
  assert.equal(isExpoPushToken('ExpoPushToken[abcdefghijklmnop]'), true);
  for (const value of ['', 'abc', 'ExponentPushToken[]', `${token}\n`, `ExponentPushToken[${'a'.repeat(300)}]`, 1, null])
    assert.equal(isExpoPushToken(value), false);
});

test('sending is off by default and refuses unsafe or incomplete settings', () => {
  assert.equal(resolvePushConfig({}), null);
  assert.equal(resolvePushConfig({ PUSH_MODE: 'disabled' }), null);
  assert.equal(resolvePushConfig(dev).origin, 'http://127.0.0.1:9');
  assert.equal(resolvePushConfig({ ...dev, PUSH_API_ORIGIN: undefined }).origin, 'https://exp.host');
  for (const change of [{ PUSH_MODE: 'other' }, { PUSH_TOKEN_ENCRYPTION_KEY: undefined }, { PUSH_ACCESS_TOKEN: undefined },
    { PUSH_ACCESS_TOKEN: 'a\nb' }, { PUSH_API_ORIGIN: 'https://collector.invalid' }, { PUSH_API_ORIGIN: 'http://127.0.0.1:9/x' },
    { APP_ENV: 'production' }, { NODE_ENV: 'production' }, { NOTIFICATION_MODE: 'mock' }])
    assert.throws(() => resolvePushConfig({ ...dev, ...change }), /Push configuration unavailable/, JSON.stringify(change));
});

test('messages carry a generic sentence and an allowed screen only', () => {
  const kinds = ['order_submitted', 'payment_approved', 'payment_declined', 'shipment_updated', 'restock_available'];
  for (const kind of kinds) {
    const message = pushMessage(kind, token);
    assert.deepEqual(Object.keys(message).sort(), ['body', 'channelId', 'data', 'title', 'to']);
    assert.deepEqual(message.data, { screen: kind === 'restock_available' ? 'engagement' : 'orders' });
    assert.ok(!/\d|http/.test(message.title + message.body));
  }
  assert.throws(() => pushMessage('other', token), /Invalid push message/);
});

const config = resolvePushConfig(dev);
const reply = (status, body) => async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

test('a send maps every ticket to its device without following redirects', async () => {
  let call;
  const result = await sendExpoMessages(config, [pushMessage('order_submitted', token), pushMessage('order_submitted', token),
    pushMessage('order_submitted', token), pushMessage('order_submitted', token)], async (url, init) => {
    call = { url, init };
    return Response.json({ data: [{ status: 'ok', id: 'ticket-1' }, { status: 'error', message: `${token} secret`,
      details: { error: 'DeviceNotRegistered' } }, { status: 'error', details: { error: 'MessageRateExceeded' } },
    { status: 'error', message: 'x', details: { error: 'Something<odd>' } }] });
  });
  assert.equal(call.url, 'http://127.0.0.1:9/--/api/v2/push/send');
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.init.headers.authorization, 'Bearer test-only-access');
  assert.equal(JSON.parse(call.init.body).length, 4);
  assert.deepEqual(result, { kind: 'answered', tickets: [{ kind: 'ticket', id: 'ticket-1' },
    { kind: 'failed', errorCode: 'DEVICE_NOT_REGISTERED' }, { kind: 'retry', errorCode: 'MESSAGE_RATE_EXCEEDED' },
    { kind: 'failed', errorCode: 'PUSH_REJECTED' }] });
});

test('request failures are split into retryable and permanent without provider text', async () => {
  const send = (reader) => sendExpoMessages(config, [pushMessage('order_submitted', token)], reader);
  for (const [reader, kind, errorCode] of [
    [reply(429, {}), 'transient', 'PUSH_RATE_LIMITED'], [reply(503, 'down'), 'transient', 'PUSH_UNAVAILABLE'],
    [async () => { throw new TypeError(`fetch ${token}`); }, 'transient', 'PUSH_UNAVAILABLE'],
    [reply(200, 'not json'), 'transient', 'PUSH_BAD_RESPONSE'], [reply(200, { data: [] }), 'transient', 'PUSH_BAD_RESPONSE'],
    [reply(200, { data: [{ status: 'ok' }] }), 'transient', 'PUSH_BAD_RESPONSE'],
    [reply(400, { errors: [] }), 'permanent', 'PUSH_REQUEST_REJECTED'], [reply(401, {}), 'permanent', 'PUSH_REQUEST_REJECTED']])
    assert.deepEqual(await send(reader), { kind, errorCode });
});

test('receipts report acceptance, device removal and missing results separately', async () => {
  let body;
  const receipts = await fetchExpoReceipts(config, ['a', 'b', 'c', 'd'], async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:9/--/api/v2/push/getReceipts');
    body = JSON.parse(init.body);
    return Response.json({ data: { a: { status: 'ok' }, b: { status: 'error', details: { error: 'DeviceNotRegistered' } },
      c: { status: 'error', message: token }, extra: { status: 'ok' } } });
  });
  assert.deepEqual(body, { ids: ['a', 'b', 'c', 'd'] });
  assert.deepEqual([...receipts], [['a', null], ['b', 'DEVICE_NOT_REGISTERED'], ['c', 'PUSH_REJECTED']]);
  assert.equal(await fetchExpoReceipts(config, ['a'], reply(500, {})), null);
});
