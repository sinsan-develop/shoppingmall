import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertPgMockBootConfig, assertPgMockRequest, readPgMockManifest, signPgMockManifest } from '../src/payments/pg-mock-gate.ts';

const runId = 'a0180018'; const key = 'k'.repeat(43);
const env = { PG_MOCK_BROWSER_MODE: 'mock', APP_ENV: 'development', NODE_ENV: 'development', PAYMENT_MODE: 'mock', API_HOST: '127.0.0.1',
  WEB_ORIGIN: 'http://127.0.0.1:9091', DATABASE_URL: `postgresql://qa:test@127.0.0.1:55432/shoppingmall_s7_pg_${runId}`,
  QA_PG_MOCK_RUN_ID: runId, QA_PG_MOCK_DB_NAME: `shoppingmall_s7_pg_${runId}`, QA_PG_MOCK_DB_SYSTEM_ID: '123', QA_PG_MOCK_MANIFEST_PATH: 'x', QA_PG_MOCK_MANIFEST_KEY: key };

test('PG 모의 브라우저는 기본 꺼짐이고 격리 개발 설정이 모두 맞을 때만 켜진다', () => {
  assert.equal(assertPgMockBootConfig({}), 'disabled');
  assert.equal(assertPgMockBootConfig({ PG_MOCK_BROWSER_MODE: 'disabled', NODE_ENV: 'production' }), 'disabled');
  assert.equal(assertPgMockBootConfig(env), 'mock');
  for (const change of [{ PG_MOCK_BROWSER_MODE: 'live' }, { APP_ENV: 'production' }, { NODE_ENV: 'production' }, { PAYMENT_MODE: 'disabled' }, { API_HOST: '0.0.0.0' }, { API_HOST: undefined },
    { WEB_ORIGIN: 'https://shop.example' }, { WEB_ORIGIN: 'http://127.0.0.1:9999' }, { DATABASE_URL: undefined },
    { DATABASE_URL: env.DATABASE_URL.replace('127.0.0.1', 'local-postgres') }, { DATABASE_URL: env.DATABASE_URL.replace('_s7_pg_a0180018', '') },
    { QA_PG_MOCK_RUN_ID: 'other' }, { QA_PG_MOCK_DB_NAME: 'shoppingmall' }, { QA_PG_MOCK_DB_SYSTEM_ID: '7622490131194466339' }, { QA_PG_MOCK_DB_SYSTEM_ID: undefined },
    { QA_PG_MOCK_MANIFEST_PATH: undefined }, { QA_PG_MOCK_MANIFEST_KEY: 'short' }])
    assert.throws(() => assertPgMockBootConfig({ ...env, ...change }), /unavailable/, JSON.stringify(change));
});

test('요청은 꺼져 있으면 404, 허용 Origin과 루프백이 아니면 403이다', () => {
  const request = { headers: { origin: env.WEB_ORIGIN }, socket: { localAddress: '127.0.0.1', remoteAddress: '::ffff:127.0.0.1' } };
  assert.doesNotThrow(() => assertPgMockRequest(request, env));
  assert.throws(() => assertPgMockRequest(request, {}), (error) => error.status === 404);
  for (const change of [{ headers: {} }, { headers: { origin: 'null' } }, { socket: { localAddress: '10.0.0.1', remoteAddress: '127.0.0.1' } },
    { socket: { localAddress: '127.0.0.1', remoteAddress: '10.0.0.2' } }, { socket: undefined }])
    assert.throws(() => assertPgMockRequest({ ...request, ...change }, env), (error) => error.status === 403);
});

test('manifest는 서명·실행·DB가 모두 맞고 고객 둘과 상품이 있어야 한다', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pg-mock-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'manifest.json'); const current = { ...env, QA_PG_MOCK_MANIFEST_PATH: file };
  const value = { version: 1, runId, dbName: env.QA_PG_MOCK_DB_NAME, systemId: '123', nonce: randomUUID(),
    accounts: { customerA: randomUUID(), customerB: randomUUID() }, productIds: [randomUUID()] };
  const save = (data, secret = key) => writeFile(file, JSON.stringify({ ...data, hmac: signPgMockManifest(data, secret) }));
  await save(value); assert.deepEqual(await readPgMockManifest(current), value);
  for (const change of [{ version: 2 }, { runId: 'b0180018' }, { dbName: 'shoppingmall' }, { systemId: '124' }, { productIds: [] }, { productIds: ['x'] },
    { accounts: { customerA: value.accounts.customerA, customerB: value.accounts.customerA } }, { extra: 1 }]) {
    await save({ ...value, ...change }); await assert.rejects(readPgMockManifest(current), /unavailable/, JSON.stringify(change));
  }
  await save(value, 'z'.repeat(43)); await assert.rejects(readPgMockManifest(current), /unavailable/);
});
