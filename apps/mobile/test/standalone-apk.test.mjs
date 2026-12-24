import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { buildEnvironment, checkApk, checkOrigins } from '../../../scripts/standalone-apk-core.mjs';

const { networkSecurityXml } = createRequire(import.meta.url)('../plugins/with-server-network.js');
const origins = { apiOrigin: 'http://172.27.253.53:9092', webOrigin: 'http://172.27.253.53:9091' };

test('모의 결제 버튼은 설정이 있어도 개발 빌드에서만 켜진다', async () => {
  const before = { dev: globalThis.__DEV__, flag: process.env.EXPO_PUBLIC_ENABLE_MOCK_PAYMENT };
  try {
    process.env.EXPO_PUBLIC_ENABLE_MOCK_PAYMENT = '1';
    globalThis.__DEV__ = false; assert.equal((await import('../src/mock-payment.ts?release')).enableMockPayment, false);
    globalThis.__DEV__ = true; assert.equal((await import('../src/mock-payment.ts?dev')).enableMockPayment, true);
  } finally {
    globalThis.__DEV__ = before.dev;
    if (before.flag === undefined) delete process.env.EXPO_PUBLIC_ENABLE_MOCK_PAYMENT; else process.env.EXPO_PUBLIC_ENABLE_MOCK_PAYMENT = before.flag;
  }
  assert.match(readFileSync(new URL('../App.tsx', import.meta.url), 'utf8'), /enableMockPayment=\{enableMockPayment\}/);
});

test('HTTP는 빌드에 넣은 서버 하나만 허용하고 HTTPS 서버면 전혀 허용하지 않는다', () => {
  const http = networkSecurityXml(origins.apiOrigin);
  assert.match(http, /<base-config cleartextTrafficPermitted="false"\s*\/>/);
  assert.deepEqual([...http.matchAll(/<domain includeSubdomains="false">([^<]+)</g)].map(([, host]) => host), ['172.27.253.53']);
  assert.equal(networkSecurityXml('https://api.example.test').includes('cleartextTrafficPermitted="true"'), false);
  assert.equal(networkSecurityXml(undefined).includes('cleartextTrafficPermitted="true"'), false);
  assert.throws(() => networkSecurityXml('http://a"><domain>evil'), /주소/);
});

test('빌드 주소가 없거나 주소만이 아니면 빌드를 시작하지 않는다', () => {
  assert.deepEqual(checkOrigins(origins), origins);
  for (const bad of [undefined, '', 'ftp://host', 'http://host/path', 'http://host/', 'http://user:pw@host', 'http://host?x=1', 'host:9092'])
    assert.throws(() => checkOrigins({ ...origins, apiOrigin: bad }), /API 주소/);
  assert.throws(() => checkOrigins({ ...origins, webOrigin: undefined }), /웹 주소/);
});

test('빌드 환경에는 두 서버 주소만 넣고 모의 기능 설정은 넘기지 않는다', () => {
  const env = buildEnvironment({ PATH: 'p', EXPO_PUBLIC_ENABLE_MOCK_PAYMENT: '1', EXPO_PUBLIC_ENABLE_PG_MOCK_BROWSER: '1', EXPO_PUBLIC_API_ORIGIN: 'http://old' }, origins);
  assert.deepEqual(Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith('EXPO_PUBLIC_'))),
    { EXPO_PUBLIC_API_ORIGIN: origins.apiOrigin, EXPO_PUBLIC_WEB_ORIGIN: origins.webOrigin });
  assert.equal(env.PATH, 'p'); assert.equal(env.NODE_ENV, 'production');
});

const good = { packageName: 'kr.owool.mall.dev', versionName: '0.1.0', versionCode: 1, debuggable: false, hasBundle: true, bundleHasOrigins: true,
  abis: ['arm64-v8a', 'x86_64'], cleartextHosts: ['172.27.253.53'], baseCleartext: false, signers: 1, permissions: ['android.permission.INTERNET'] };
const expected = { packageName: 'kr.owool.mall.dev', versionName: '0.1.0', versionCode: 1, apiOrigin: origins.apiOrigin };
test('APK가 계약과 다르면 어느 점이 다른지 알리고 거부한다', () => {
  assert.deepEqual(checkApk(good, expected), []);
  for (const [change, reason] of [[{ debuggable: true }, /디버그/], [{ hasBundle: false }, /실행 코드/], [{ bundleHasOrigins: false }, /서버 주소/], [{ abis: ['x86_64'] }, /CPU/],
    [{ cleartextHosts: ['172.27.253.53', 'other'] }, /HTTP/], [{ baseCleartext: true }, /HTTP/], [{ signers: 0 }, /서명/], [{ versionCode: 2 }, /버전/], [{ packageName: 'x' }, /앱 ID/],
    [{ permissions: ['android.permission.SYSTEM_ALERT_WINDOW'] }, /권한/]])
    assert.match(checkApk({ ...good, ...change }, expected).join(), reason);
  assert.deepEqual(checkApk({ ...good, cleartextHosts: [] }, { ...expected, apiOrigin: 'https://api.example.test' }), []);
});

test('앱 설정에 빌드 번호와 서버 허용 설정, 쓰지 않는 권한 제거가 있다', () => {
  const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  assert.ok(Number.isInteger(expo.android.versionCode) && expo.android.versionCode > 0);
  assert.ok(expo.plugins.includes('./plugins/with-server-network.js'));
  for (const name of ['SYSTEM_ALERT_WINDOW', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE']) assert.ok(expo.android.blockedPermissions.includes(`android.permission.${name}`), name);
});
