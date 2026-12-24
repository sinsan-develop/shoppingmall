import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createDevicePush, notificationScreen } from '../src/device-push-core.ts';

const token = 'ExponentPushToken[test-only_abcdefghij]';
const projectId = '11111111-1111-4111-8111-111111111111';
const installationId = '22222222-2222-4222-8222-222222222222';
function device({ permission = { granted: true, status: 'granted' }, channel = null, getToken = async () => ({ data: token }),
  stored = null, last = null, platform = 'android', project = projectId, timeoutMs } = {}) {
  const calls = []; let saved = stored; let listener;
  const push = createDevicePush({ AndroidImportance: { NONE: 0, DEFAULT: 3 },
    getPermissionsAsync: async () => permission, getNotificationChannelAsync: async () => channel,
    setNotificationChannelAsync: async (id) => { calls.push(['channel', id]); },
    getExpoPushTokenAsync: async (input) => { calls.push(['token', input]); return getToken(); },
    getLastNotificationResponse: () => last, clearLastNotificationResponse: () => { calls.push(['clear']); },
    addNotificationResponseReceivedListener: (value) => { listener = value; return { remove: () => { listener = undefined; } }; },
  }, { platform, projectId: project, createId: () => installationId, timeoutMs,
    installation: { read: async () => saved, write: async (value) => { calls.push(['save', value]); saved = value; } } });
  return { push, calls, tap: (value) => listener?.(value), listening: () => Boolean(listener) };
}
const response = (data) => ({ notification: { request: { content: { data }, trigger: { type: 'push' } } } });

test('권한과 설정을 확인한 뒤에만 token을 받고 설치 ID를 다시 쓴다', async () => {
  const first = device();
  assert.deepEqual(await first.push.acquire(), { installationId, token });
  assert.deepEqual(first.calls, [['channel', 'owoolmall-notices'], ['save', installationId], ['token', { projectId }]]);
  const kept = '33333333-3333-4333-8333-333333333333';
  const second = device({ stored: kept, channel: { importance: 3 } });
  assert.equal((await second.push.acquire()).installationId, kept);
  assert.deepEqual(second.calls, [['token', { projectId }]]);
  assert.equal((await device({ stored: 'broken' }).push.acquire()).installationId, installationId);
});

test('권한이 없거나 꺼진 채널이면 token을 요청하지 않고 권한도 묻지 않는다', async () => {
  for (const options of [{ permission: { granted: false, status: 'denied' } }, { channel: { importance: 0 } }]) {
    const value = device(options);
    await assert.rejects(value.push.acquire(), /permission_required/); assert.deepEqual(value.calls, []);
  }
  await assert.rejects(device({ platform: 'ios' }).push.acquire(), /setup_required/);
});

test('설정 부족은 가짜 token 없이 연결 실패와 구분한다', async () => {
  for (const project of [null, '', 'not-a-project']) {
    const value = device({ project });
    await assert.rejects(value.push.acquire(), /setup_required/); assert.equal(value.calls.some(([name]) => name === 'token'), false);
  }
  const fail = (error) => device({ getToken: async () => { throw error; } }).push.acquire();
  await assert.rejects(fail(Error('Default FirebaseApp is not initialized in this process')), /setup_required/);
  await assert.rejects(fail(Object.assign(Error('x'), { code: 'ERR_NOTIFICATIONS_NO_EXPERIENCE_ID' })), /setup_required/);
  await assert.rejects(fail(Error(`network ${token}`)), (error) => error.message === 'token_unavailable');
  await assert.rejects(device({ getToken: async () => ({ data: 'other' }) }).push.acquire(), /token_unavailable/);
  await assert.rejects(device({ timeoutMs: 5, getToken: () => new Promise(() => {}) }).push.acquire(), /token_unavailable/);
});

test('알림은 허용된 화면만 열고 앱을 켠 알림은 한 번만 처리한다', () => {
  assert.equal(notificationScreen({ screen: 'orders' }), 'orders'); assert.equal(notificationScreen({ screen: 'engagement' }), 'engagement');
  for (const data of [undefined, null, {}, { screen: 'login' }, { screen: 'constructor' }, { url: 'https://x.invalid' }]) assert.equal(notificationScreen(data), undefined);
  const opened = []; const value = device({ last: response({ screen: 'orders' }) });
  const stop = value.push.onOpen((screen) => opened.push(screen));
  value.tap(response({ screen: 'engagement' })); value.tap(response({ screen: 'cart' }));
  value.tap({ notification: { request: { content: { data: { screen: 'orders' } }, trigger: null } } });
  assert.deepEqual(opened, ['orders', 'engagement']); assert.ok(value.calls.some(([name]) => name === 'clear'));
  stop(); assert.equal(value.listening(), false);
});

test('푸시에 필요한 네 권한만 차단에서 빠진다', async () => {
  const { expo } = JSON.parse(await readFile(new URL('../app.json', import.meta.url), 'utf8'));
  const blocked = expo.android.blockedPermissions;
  for (const name of ['android.permission.ACCESS_NETWORK_STATE', 'android.permission.WAKE_LOCK', 'android.permission.RECEIVE_BOOT_COMPLETED',
    'com.google.android.c2dm.permission.RECEIVE']) assert.equal(blocked.includes(name), false, name);
  assert.equal(blocked.length, 20); assert.ok(blocked.includes('com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE'));
  assert.equal(blocked.filter((name) => /badge|BADGE|SHORTCUT|UPDATE_COUNT|SETTINGS/.test(name)).length, 16);
});
