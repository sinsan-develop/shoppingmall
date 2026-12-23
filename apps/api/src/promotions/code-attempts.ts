import type { Pool } from 'pg';
import type { PromotionRule } from './rules.js';

export type CodeAttempt = { code: string; kind: PromotionRule['kind'] };
export const maxRejectedCodes = 10;

/** 공용 코드를 마구 넣어 보며 찾지 못하게, 고객마다 15분 동안 틀린 코드를 10번까지만 받는다. */
export async function checkCodeAttempts(pool: Pool, accountId: string, attempts: readonly CodeAttempt[]): Promise<void> {
  if (!attempts.length) return;
  const client = await pool.connect();
  let refusal = '';
  try {
    await client.query('BEGIN');
    // 동시에 보낸 요청도 한 줄로 세워 횟수를 정확히 센다
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', ['promotion-code', accountId]);
    const recent = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_events
      WHERE occurred_at>clock_timestamp()-interval '15 minutes' AND actor_account_id=$1
        AND action='promotion_code_rejected'`, [accountId]);
    if (recent.rows[0].n >= maxRejectedCodes) refusal = 'Promotion code limited';
    else {
      const wanted = [...new Set(attempts.map(({ code, kind }) => `${kind}:${code.trim().toUpperCase()}`))];
      const known = await client.query<{ value: string }>(`SELECT c.kind||':'||p.code AS value
        FROM promotion_codes p JOIN promotion_versions v ON v.id=p.version_id
        JOIN promotion_campaigns c ON c.id=v.campaign_id WHERE c.kind||':'||p.code=ANY($1::text[])`, [wanted]);
      const valid = new Set(known.rows.map(({ value }) => value));
      if (wanted.some((value) => !valid.has(value))) {
        refusal = 'Promotion unavailable';
        // 입력한 코드 자체는 남기지 않는다
        await client.query(`INSERT INTO audit_events
          (actor_account_id,active_role,action,target_type,target_id,occurred_at)
          VALUES ($1::uuid,'customer','promotion_code_rejected','account',$1::uuid::text,clock_timestamp())`, [accountId]);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  if (refusal) throw new Error(refusal);
}
