import type { Pool } from 'pg';
import { maskContact } from './profile.js';

export const deletionPageSize = 50;

export type OwnDeletionRequest = { status: string; requestedAt: Date };
export type AdminDeletionRequest = OwnDeletionRequest & { id: string; accountId: string; contacts: string[] };

/** 관리자가 계정을 구분할 만큼만 보여 주고 원래 연락처·공급자 번호는 내보내지 않는다. */
export function maskIdentity(kind: string, identifier: string): string {
  if (kind === 'phone') return maskContact(identifier);
  if (kind === 'kakao') return '카카오 계정';
  if (kind === 'apple') return '애플 계정';
  const at = identifier.lastIndexOf('@');
  if (at < 0) return '***';
  return `${identifier.slice(0, Math.min(2, at - 1))}***${identifier.slice(at)}`;
}

export async function readOwnDeletionRequest(pool: Pool, accountId: string): Promise<OwnDeletionRequest | null> {
  return (await pool.query<OwnDeletionRequest>(`SELECT status,requested_at AS "requestedAt"
    FROM account_deletion_requests WHERE account_id=$1 AND status<>'completed'
    ORDER BY requested_at DESC,id LIMIT 1`, [accountId])).rows[0] ?? null;
}

/** 처리하지 않은 요청을 오래된 순서로 조회만 한다. 실제 삭제·보존 기준은 아직 정해지지 않았다. */
export async function listDeletionRequests(pool: Pool, page: number) {
  const total = (await pool.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM account_deletion_requests WHERE status<>'completed'")).rows[0].n;
  const rows = (await pool.query<OwnDeletionRequest & { id: string; accountId: string;
    identities: { kind: string; identifier: string }[] }>(`SELECT r.id,r.account_id AS "accountId",r.status,
      r.requested_at AS "requestedAt",
      coalesce((SELECT json_agg(json_build_object('kind',i.kind,'identifier',i.identifier) ORDER BY i.kind,i.id)
        FROM account_identities i WHERE i.account_id=r.account_id),'[]') AS identities
    FROM account_deletion_requests r WHERE r.status<>'completed'
    ORDER BY r.requested_at,r.id LIMIT $1 OFFSET $2`,
  [deletionPageSize, (page - 1) * deletionPageSize])).rows;
  const items: AdminDeletionRequest[] = rows.map(({ identities, ...row }) => ({ ...row,
    contacts: identities.map(({ kind, identifier }) => maskIdentity(kind, identifier)) }));
  return { total, pageSize: deletionPageSize, items };
}
