import type { PoolClient } from 'pg';

/**
 * Rolls back without throwing, so file compensation still runs after the connection is lost.
 * Returns false only when COMMIT was sent and the outcome is unknown: the rows may exist, so files
 * they could point to must be kept.
 */
export async function rollback(client: PoolClient, commitSent: boolean): Promise<boolean> {
  try { await client.query('ROLLBACK'); return true; }
  catch { return !commitSent; }
}
