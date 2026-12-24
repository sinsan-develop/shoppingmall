import type { PoolClient } from 'pg';
import type { NotificationClaim } from './worker.js';

/** null: still wanted and on sale. The caller's transaction keeps the product decision locked. */
export async function restockFailureCode(client: PoolClient,
  claim: Pick<NotificationClaim,'restockSubscriptionId' | 'accountId'>): Promise<string | null> {
  // Take the product decision lock in its own statement. A combined eligibility
  // SELECT can keep a snapshot taken before waiting for a concurrent stock edit.
  await client.query(
    `SELECT p.id FROM restock_subscriptions s JOIN products p ON p.id=s.product_id
     WHERE s.id=$1 AND s.account_id=$2 FOR SHARE OF p`,
    [claim.restockSubscriptionId,claim.accountId]);
  const current = await client.query<{ status:string; available:boolean }>(
    `SELECT s.status,EXISTS (
       SELECT 1 FROM product_publications pub
       JOIN product_revisions r ON r.id=pub.revision_id AND r.status='approved'
       JOIN product_options o ON o.revision_id=r.id AND o.name=s.option_name
       JOIN inventory_levels i ON i.option_id=o.id AND i.sellable_quantity>0
       WHERE pub.product_id=s.product_id AND NOT EXISTS
         (SELECT 1 FROM product_sale_stop_requests stop
          WHERE stop.product_id=s.product_id AND stop.status='approved')
     ) AS available
     FROM restock_subscriptions s
     WHERE s.id=$1 AND s.account_id=$2 FOR SHARE OF s`,
    [claim.restockSubscriptionId,claim.accountId]);
  if (current.rows[0]?.status !== 'active') return 'SUBSCRIPTION_INACTIVE';
  return current.rows[0].available ? null : 'RESTOCK_UNAVAILABLE';
}
