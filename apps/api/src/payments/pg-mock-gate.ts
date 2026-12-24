import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { PgMockError, pgMockUuid } from './pg-mock-registry.js';

type Env = Record<string, string | undefined>;
export type PgMockManifest = { version: 1; runId: string; dbName: string; systemId: string; nonce: string;
  accounts: { customerA: string; customerB: string }; productIds: string[] };
export type PgMockBinding = { accountIds: string[]; productIds: string[] };
export type PgMockRequest = { headers: { origin?: string; cookie?: string; 'idempotency-key'?: string };
  socket?: { localAddress?: string; remoteAddress?: string } };
const protectedSystemId = '7622490131194466339';
const webOrigin = 'http://127.0.0.1:9091';
const unavailable = () => new PgMockError(503);

/** Off by default. Anything but a private, disposable development database stops the process. */
export function assertPgMockBootConfig(env: Env): 'disabled' | 'mock' {
  const mode = env.PG_MOCK_BROWSER_MODE ?? 'disabled';
  if (mode === 'disabled') return mode;
  const runId = env.QA_PG_MOCK_RUN_ID ?? '';
  if (mode !== 'mock' || env.APP_ENV !== 'development' || env.NODE_ENV === 'production' || env.PAYMENT_MODE !== 'mock' ||
      env.API_HOST !== '127.0.0.1' || env.WEB_ORIGIN !== webOrigin || !/^[0-9a-f]{8}$/.test(runId) ||
      env.QA_PG_MOCK_DB_NAME !== `shoppingmall_s7_pg_${runId}` || !/^\d+$/.test(env.QA_PG_MOCK_DB_SYSTEM_ID ?? '') ||
      env.QA_PG_MOCK_DB_SYSTEM_ID === protectedSystemId || !env.QA_PG_MOCK_MANIFEST_PATH ||
      (env.QA_PG_MOCK_MANIFEST_KEY?.length ?? 0) < 32) throw unavailable();
  let database: URL;
  try { database = new URL(env.DATABASE_URL ?? ''); } catch { throw unavailable(); }
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || !['127.0.0.1', 'localhost'].includes(database.hostname) ||
      database.pathname !== `/${env.QA_PG_MOCK_DB_NAME}`) throw unavailable();
  return mode;
}

export function assertPgMockRequest(request: PgMockRequest, env: Env): void {
  if (assertPgMockBootConfig(env) !== 'mock') throw new PgMockError(404);
  const loopback = (value?: string) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(value ?? '');
  if (request.headers.origin !== env.WEB_ORIGIN || !loopback(request.socket?.localAddress) ||
      !loopback(request.socket?.remoteAddress)) throw new PgMockError(403);
}

export function signPgMockManifest(value: PgMockManifest, secret: string): string {
  return createHmac('sha256', secret).update(JSON.stringify(value)).digest('hex');
}

export async function readPgMockManifest(env: Env): Promise<PgMockManifest> {
  try {
    const { hmac, ...value } = JSON.parse(await readFile(env.QA_PG_MOCK_MANIFEST_PATH ?? '', 'utf8')) as PgMockManifest & { hmac: string };
    const { customerA, customerB } = value.accounts;
    if (Object.keys(value).sort().join() !== 'accounts,dbName,nonce,productIds,runId,systemId,version' || value.version !== 1 ||
        value.runId !== env.QA_PG_MOCK_RUN_ID || value.dbName !== env.QA_PG_MOCK_DB_NAME || value.systemId !== env.QA_PG_MOCK_DB_SYSTEM_ID ||
        !pgMockUuid.test(value.nonce) || !pgMockUuid.test(customerA) || !pgMockUuid.test(customerB) || customerA === customerB ||
        !Array.isArray(value.productIds) || !value.productIds.length || value.productIds.some((id) => !pgMockUuid.test(id)) ||
        !/^[0-9a-f]{64}$/.test(hmac) || !timingSafeEqual(Buffer.from(hmac, 'hex'),
          Buffer.from(signPgMockManifest(value, env.QA_PG_MOCK_MANIFEST_KEY ?? ''), 'hex'))) throw unavailable();
    return value;
  } catch { throw unavailable(); }
}

/** The signed file, the environment and the connected database must name the same disposable run. */
export async function attestPgMockDatabase(pool: Pool, env: Env): Promise<PgMockBinding> {
  try {
    const manifest = await readPgMockManifest(env);
    const identity = (await pool.query(`SELECT current_database() AS name,system_identifier::text AS id
      FROM pg_control_system()`)).rows[0];
    if (identity?.name !== manifest.dbName || identity.id !== manifest.systemId || identity.id === protectedSystemId) throw unavailable();
    const accountIds = Object.values(manifest.accounts);
    const found = (await pool.query(`SELECT
      (SELECT count(*)::int FROM accounts a WHERE a.id=ANY($1::uuid[]) AND a.disabled_at IS NULL AND EXISTS
        (SELECT 1 FROM account_roles r WHERE r.account_id=a.id AND r.role='customer')) AS accounts,
      (SELECT count(*)::int FROM products WHERE id=ANY($2::uuid[])) AS products`, [accountIds, manifest.productIds])).rows[0];
    if (found.accounts !== 2 || found.products !== manifest.productIds.length) throw unavailable();
    return { accountIds, productIds: manifest.productIds };
  } catch { throw unavailable(); }
}
