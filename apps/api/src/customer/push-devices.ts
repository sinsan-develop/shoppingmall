import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { AccessContext } from '../access.js';
import { hashSessionToken } from '../auth/credentials.js';
import { livePushDevice } from '../notifications/live-devices.js';
import { isExpoPushToken, sealPushToken } from '../notifications/push-config.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type DeviceInput = { installationId: string; token: string };

function deviceInput(body: unknown): DeviceInput {
  const input = body as Record<string, unknown> | null;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).sort().join() !== 'installationId,platform,provider,token' ||
      input.provider !== 'expo' || input.platform !== 'android' || typeof input.installationId !== 'string' ||
      !uuid.test(input.installationId) || !isExpoPushToken(input.token)) throw new Error('Invalid push device');
  return { installationId: input.installationId.toLowerCase(), token: input.token };
}

async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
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

const audit = (client: PoolClient, accountId: string, action: 'add' | 'remove', deviceId: string) => client.query(
  `INSERT INTO audit_events(actor_account_id,active_role,action,target_type,target_id)
   VALUES($1,'customer',$2,'push_device',$3)`, [accountId, `customer.push_device_${action}`, deviceId]);

/** The sign-in session, not the app supplied installation ID, is what proves ownership. */
export async function registerPushDevice(pool: Pool, actor: AccessContext, sessionToken: string, key: Buffer, body: unknown) {
  const { installationId, token } = deviceInput(body);
  const tokenHash = createHash('sha256').update(token).digest('hex');
  try {
    return await transaction(pool, async (client) => {
      await client.query('SELECT id FROM accounts WHERE id=$1 FOR NO KEY UPDATE', [actor.accountId]);
      // Held until commit so a simultaneous sign-out is ordered after this registration.
      const session = (await client.query<{ id: string }>(`SELECT id FROM auth_sessions WHERE token_hash=$1
        AND account_id=$2 AND role='customer' AND revoked_at IS NULL AND expires_at>now() FOR SHARE`,
      [hashSessionToken(sessionToken), actor.accountId])).rows[0];
      if (!session) throw new Error('Session unavailable');
      const holders = (await client.query<{ id: string; mine: boolean; same: boolean; live: boolean }>(
        `SELECT d.id,d.account_id=$1 AS mine,(${livePushDevice}) AS live,
           d.token_hash=$2 AND d.session_id=$3 AND d.installation_id=$4 AS same
         FROM push_devices d WHERE d.status='active' AND (d.token_hash=$2 OR
           (d.account_id=$1 AND (d.session_id=$3 OR d.installation_id=$4)))
         ORDER BY d.id FOR UPDATE OF d`, [actor.accountId, tokenHash, session.id, installationId])).rows;
      const same = holders.find((item) => item.mine && item.same);
      if (same) return { id: same.id };
      if (holders.some((item) => !item.mine && item.live)) throw new Error('Push device conflict');
      for (const item of holders) await client.query(`UPDATE push_devices SET status='disabled',token_ciphertext=NULL,
        disabled_at=clock_timestamp(),disabled_reason=$2 WHERE id=$1`, [item.id, item.live ? 'REPLACED' : 'SESSION_ENDED']);
      const { id } = (await client.query<{ id: string }>(`INSERT INTO push_devices
        (account_id,session_id,installation_id,provider,platform,token_hash,token_ciphertext)
        VALUES($1,$2,$3,'expo','android',$4,$5) RETURNING id`,
      [actor.accountId, session.id, installationId, tokenHash, sealPushToken(key, actor.accountId, token)])).rows[0];
      await audit(client, actor.accountId, 'add', id);
      return { id };
    });
  } catch (error) {
    // Two accounts can race for the same phone; the unique index lets only one through.
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') throw new Error('Push device conflict');
    throw error;
  }
}

export async function listPushDevices(pool: Pool, actor: AccessContext, sessionToken: string) {
  return (await pool.query(`SELECT d.id,d.provider,d.platform,d.registered_at AS "registeredAt",
      EXISTS(SELECT 1 FROM auth_sessions c WHERE c.id=d.session_id AND c.token_hash=$2) AS current
    FROM push_devices d WHERE d.account_id=$1 AND ${livePushDevice}
    ORDER BY current DESC,d.registered_at DESC,d.id`, [actor.accountId, hashSessionToken(sessionToken)])).rows;
}

/** Repeating a removal succeeds, so a lost answer can be retried. */
export async function removePushDevice(pool: Pool, actor: AccessContext, id: string) {
  if (!uuid.test(id)) throw new Error('Invalid push device');
  return transaction(pool, async (client) => {
    const row = (await client.query<{ status: string }>(`SELECT status FROM push_devices
      WHERE id=$1 AND account_id=$2 FOR UPDATE`, [id, actor.accountId])).rows[0];
    if (!row) throw new Error('Push device unavailable');
    if (row.status === 'active') {
      await client.query(`UPDATE push_devices SET status='disabled',token_ciphertext=NULL,disabled_at=clock_timestamp(),
        disabled_reason='CUSTOMER' WHERE id=$1`, [id]);
      await audit(client, actor.accountId, 'remove', id);
    }
    return { id };
  });
}
