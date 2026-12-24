import type { Pool, PoolClient } from 'pg';
import { hashPassword } from './credentials.js';

export type AdminTarget = { database: string; systemId: string };
export type AdminInput = { email: string; password: string };
/** pending: 링크로 등록만 되고 비밀번호가 없는 관리자, conflict: 이 명령이 다룰 수 없는 상태 */
export type AdminState = { admins: number; status: 'none' | 'pending' | 'configured' | 'conflict' };

/** 화면에 그대로 보여도 되는 안내만 담는다. */
export class AdminAccountError extends Error {}

type Queryable = Pick<PoolClient, 'query'>;

async function assertTarget(db: Queryable, target: AdminTarget): Promise<void> {
  const found = await db.query('SELECT current_database() AS db, system_identifier::text AS id FROM pg_control_system()');
  if (found.rows[0]?.db !== target.database || found.rows[0]?.id !== target.systemId) {
    throw new AdminAccountError('대상 DB가 지정한 값과 다릅니다. 아무것도 바꾸지 않았습니다.');
  }
}

async function readState(db: Queryable): Promise<AdminState> {
  const found = await db.query(`SELECT a.disabled_at, i.password_hash IS NOT NULL AS has_password,
      i.verified_at IS NOT NULL AS verified
    FROM account_roles r JOIN accounts a ON a.id=r.account_id
    LEFT JOIN account_identities i ON i.account_id=a.id AND i.kind='email'
    WHERE r.role='admin'`);
  const count = await db.query("SELECT count(*)::int AS n FROM account_roles WHERE role='admin'");
  const admins = count.rows[0].n as number;
  if (admins === 0) return { admins, status: 'none' };
  if (found.rows.some((row) => row.has_password && row.verified && !row.disabled_at)) {
    return { admins, status: 'configured' };
  }
  const only = found.rows[0];
  const pending = admins === 1 && found.rowCount === 1 && !only.disabled_at && !only.has_password && !only.verified;
  return { admins, status: pending ? 'pending' : 'conflict' };
}

export async function inspectAdmin(pool: Pool, target: AdminTarget): Promise<AdminState> {
  await assertTarget(pool, target);
  return readState(pool);
}

async function change(pool: Pool, target: AdminTarget, input: AdminInput,
  apply: (client: PoolClient, email: string, passwordHash: string) => Promise<void>): Promise<void> {
  const passwordHash = await hashPassword(input.password);
  const client = await pool.connect();
  let failure: Error | undefined;
  try {
    await client.query('BEGIN');
    await assertTarget(client, target);
    // 링크 방식의 provisionInitialAdmin과 같은 잠금을 써서 두 방식이 겹쳐도 관리자는 한 명이다.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('initial-admin'), hashtext('provision'))");
    await apply(client, input.email.trim().toLowerCase(), passwordHash);
    await client.query('COMMIT');
  } catch (error) {
    failure = error instanceof Error ? error : new Error('Admin account change failed');
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release(failure && !(failure instanceof AdminAccountError) ? failure : undefined);
  }
}

// 링크를 쓰는 쪽은 링크→이메일 순서로 잠근다. 교착을 피하려고 여기서도 링크를 먼저 폐기한다.
async function revokeLinks(client: PoolClient, accountId: string): Promise<void> {
  await client.query(`UPDATE auth_action_tokens SET revoked_at=now()
    WHERE account_id=$1 AND consumed_at IS NULL AND revoked_at IS NULL`, [accountId]);
}

async function audit(client: PoolClient, accountId: string, action: string): Promise<void> {
  await client.query(`INSERT INTO audit_events (actor_account_id,active_role,action,target_type,target_id,details)
    VALUES ($1,'admin',$2,'account',$3,'{"method":"terminal"}')`, [accountId, action, accountId]);
}

export async function createAdmin(pool: Pool, target: AdminTarget, input: AdminInput): Promise<void> {
  await change(pool, target, input, async (client, email, passwordHash) => {
    const state = await readState(client);
    if (state.status === 'configured' || state.status === 'conflict') {
      throw new AdminAccountError('이미 관리자가 있어 새로 만들지 않았습니다.');
    }
    if (state.status === 'pending') {
      const grant = await client.query("SELECT account_id FROM account_roles WHERE role='admin' FOR UPDATE");
      const accountId = grant.rows[0].account_id as string;
      await revokeLinks(client, accountId);
      const updated = await client.query(`UPDATE account_identities SET password_hash=$3, verified_at=now()
        WHERE account_id=$1 AND kind='email' AND identifier=$2
          AND password_hash IS NULL AND verified_at IS NULL`, [accountId, email, passwordHash]);
      if (updated.rowCount !== 1) {
        throw new AdminAccountError('이미 다른 이메일로 등록되었거나 방금 설정된 관리자가 있어 바꾸지 않았습니다.');
      }
      await audit(client, accountId, 'auth.admin_create');
      return;
    }
    const account = await client.query('INSERT INTO accounts DEFAULT VALUES RETURNING id');
    const accountId = account.rows[0].id as string;
    const identity = await client.query(`INSERT INTO account_identities
      (account_id,kind,identifier,password_hash,verified_at) VALUES ($1,'email',$2,$3,now())
      ON CONFLICT (kind,identifier) DO NOTHING`, [accountId, email, passwordHash]);
    if (identity.rowCount !== 1) {
      throw new AdminAccountError('이 이메일은 다른 계정에서 쓰고 있어 관리자로 만들지 않았습니다.');
    }
    await client.query("INSERT INTO account_roles (account_id,role) VALUES ($1,'admin')", [accountId]);
    await audit(client, accountId, 'auth.admin_create');
  });
}

export async function resetAdminPassword(pool: Pool, target: AdminTarget, input: AdminInput): Promise<void> {
  await change(pool, target, input, async (client, email, passwordHash) => {
    const mismatch = '이메일이 일치하는 사용 중인 관리자가 없어 바꾸지 않았습니다.';
    const found = await client.query(`SELECT i.account_id FROM account_identities i
      JOIN account_roles r ON r.account_id=i.account_id AND r.role='admin'
      WHERE i.kind='email' AND i.identifier=$1`, [email]);
    if (found.rowCount !== 1) throw new AdminAccountError(mismatch);
    const accountId = found.rows[0].account_id as string;
    await revokeLinks(client, accountId);
    const updated = await client.query(`UPDATE account_identities i SET password_hash=$3
      FROM accounts a WHERE i.account_id=$1 AND i.kind='email' AND i.identifier=$2
        AND i.password_hash IS NOT NULL AND i.verified_at IS NOT NULL
        AND a.id=i.account_id AND a.disabled_at IS NULL`, [accountId, email, passwordHash]);
    if (updated.rowCount !== 1) throw new AdminAccountError(mismatch);
    await client.query('UPDATE auth_sessions SET revoked_at=now() WHERE account_id=$1 AND revoked_at IS NULL', [accountId]);
    await audit(client, accountId, 'auth.admin_reset');
  });
}
