import type { Pool } from 'pg';
import { canAccess, type AccessContext } from '../access.js';
import { approveStockIncrease, planStockEntry } from './stock-policy.js';
import { queueNotificationEvent } from '../notifications/event-queue.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class InventoryService {
  constructor(private readonly pool: Pool) {}

  async listOwned(actor: AccessContext) {
    if (!actor.sellerId || !canAccess(actor, 'change-stock', { sellerId: actor.sellerId })) throw new Error('Forbidden');
    const result = await this.pool.query<{
      optionId: string; productId: string; title: string; optionName: string;
      onHand: number; sellable: number; pendingRequestId: string | null;
      activeReservationQuantity: number; deferredZeroPending: boolean;
    }>(
      `SELECT o.id AS "optionId",p.id AS "productId",r.title,o.name AS "optionName",
              coalesce(i.on_hand_quantity,0) AS "onHand",
              coalesce(i.sellable_quantity,0) AS sellable,
              q.id AS "pendingRequestId",
              coalesce(held.quantity,0)::int AS "activeReservationQuantity",
              deferred.id IS NOT NULL AS "deferredZeroPending"
       FROM product_options o JOIN product_revisions r ON r.id=o.revision_id
       JOIN products p ON p.id=r.product_id
       LEFT JOIN product_publications pub ON pub.product_id=p.id
       LEFT JOIN inventory_levels i ON i.option_id=o.id
       LEFT JOIN stock_change_requests q ON q.option_id=o.id AND q.status='pending'
       LEFT JOIN LATERAL (
         SELECT sum(l.quantity) AS quantity FROM checkout_reservation_lines l
         JOIN checkout_reservations h ON h.id=l.reservation_id
         WHERE l.option_id=o.id AND h.status='ACTIVE' AND h.expires_at>clock_timestamp()
       ) held ON true
       LEFT JOIN inventory_deferred_stock_targets deferred
         ON deferred.option_id=o.id AND deferred.status='pending'
       WHERE p.seller_id=$1 AND r.status <> 'rejected'
         AND (pub.revision_id=r.id OR (pub.product_id IS NULL AND r.version=1))
       ORDER BY r.title,o.display_order,o.id LIMIT 200`, [actor.sellerId],
    );
    return result.rows;
  }

  async listPending(actor: AccessContext) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    const result = await this.pool.query<{
      requestId: string; optionId: string; sellerName: string; title: string;
      optionName: string; targetOnHand: number; sellable: number; createdAt: Date;
    }>(
      `SELECT q.id AS "requestId",o.id AS "optionId",s.display_name AS "sellerName",
              r.title,o.name AS "optionName",q.target_on_hand AS "targetOnHand",
              coalesce(i.sellable_quantity,0) AS sellable,q.created_at AS "createdAt"
       FROM stock_change_requests q JOIN product_options o ON o.id=q.option_id
       JOIN product_revisions r ON r.id=o.revision_id JOIN products p ON p.id=r.product_id
       JOIN sellers s ON s.id=p.seller_id
       LEFT JOIN inventory_levels i ON i.option_id=o.id
       WHERE q.status='pending' ORDER BY q.created_at,q.id LIMIT 100`,
    );
    return result.rows;
  }

  async setStock(actor: AccessContext, optionId: string, target: number) {
    if (!actor.sellerId || !canAccess(actor, 'change-stock', { sellerId: actor.sellerId })) throw new Error('Forbidden');
    if (!uuid.test(optionId)) throw new Error('Invalid stock target');
    if (!Number.isSafeInteger(target) || target < 0 || target > 1_000_000_000) throw new Error('Invalid stock');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // The product lock below serializes stock; ordering customers hold it while reading this account.
      await client.query('SELECT id FROM accounts WHERE id=$1 FOR KEY SHARE', [actor.accountId]);
      const option = await client.query<{ product_id: string }>(
        `SELECT r.product_id FROM product_options o
         JOIN product_revisions r ON r.id=o.revision_id WHERE o.id=$1`, [optionId],
      );
      if (!option.rows[0]) throw new Error('Forbidden');
      await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE', [option.rows[0].product_id]);
      const owned = await client.query<{ seller_id: string; product_id: string; revision_id: string }>(
        `SELECT p.seller_id,p.id AS product_id,r.id AS revision_id
         FROM product_options o JOIN product_revisions r ON r.id=o.revision_id
         JOIN products p ON p.id=r.product_id WHERE o.id=$1 FOR UPDATE OF o`, [optionId],
      );
      if (owned.rows[0]?.seller_id !== actor.sellerId) throw new Error('Forbidden');
      const publication = await client.query<{ revision_id: string }>(
        'SELECT revision_id FROM product_publications WHERE product_id=$1', [owned.rows[0].product_id],
      );
      if (publication.rows[0] && publication.rows[0].revision_id !== owned.rows[0].revision_id) {
        throw new Error('Published option required');
      }
      await client.query('INSERT INTO inventory_levels(option_id) VALUES ($1) ON CONFLICT DO NOTHING', [optionId]);
      const result = await client.query<{ on_hand_quantity: number; sellable_quantity: number }>(
        'SELECT on_hand_quantity,sellable_quantity FROM inventory_levels WHERE option_id=$1 FOR UPDATE', [optionId],
      );
      const held = await client.query<{ quantity: string }>(
        `SELECT coalesce(sum(l.quantity),0)::text AS quantity FROM checkout_reservation_lines l
         JOIN checkout_reservations h ON h.id=l.reservation_id
         WHERE l.option_id=$1 AND h.status='ACTIVE' AND h.expires_at>clock_timestamp()`, [optionId],
      );
      const reserved = Number(held.rows[0].quantity);
      if (target > 0 && target < reserved) throw new Error('Active reservation stock conflict');
      const planned = target === 0 && reserved > 0
        ? { onHand: result.rows[0].on_hand_quantity, sellable: 0, requiresApproval: false }
        : planStockEntry({ onHand: result.rows[0].on_hand_quantity,
          sellable: result.rows[0].sellable_quantity }, target);
      await client.query(
        `UPDATE inventory_levels SET on_hand_quantity=$2,sellable_quantity=$3,updated_at=now()
         WHERE option_id=$1`, [optionId, planned.onHand, planned.sellable],
      );
      await client.query(
        `UPDATE stock_change_requests SET status='superseded',decided_at=now()
         WHERE option_id=$1 AND status='pending'`, [optionId],
      );
      if (target === 0 && reserved > 0) {
        await client.query(
          `INSERT INTO inventory_deferred_stock_targets(option_id,target_on_hand,requested_by_account_id)
           VALUES ($1,0,$2) ON CONFLICT (option_id) WHERE status='pending'
           DO UPDATE SET requested_by_account_id=EXCLUDED.requested_by_account_id,
             requested_at=clock_timestamp()`, [optionId, actor.accountId],
        );
      } else {
        await client.query(
          `UPDATE inventory_deferred_stock_targets SET status='superseded'
           WHERE option_id=$1 AND status='pending'`, [optionId],
        );
      }
      let requestId: string | null = null;
      if (planned.requiresApproval) {
        const request = await client.query<{ id: string }>(
          `INSERT INTO stock_change_requests(option_id,target_on_hand,requested_by_account_id)
           VALUES ($1,$2,$3) RETURNING id`, [optionId, target, actor.accountId],
        );
        requestId = request.rows[0].id;
      }
      await client.query(
        `INSERT INTO audit_events(actor_account_id,active_role,seller_id,action,target_type,target_id)
         VALUES ($1,'seller',$2,'inventory.stock_entry','product_option',$3)`,
        [actor.accountId, actor.sellerId, optionId],
      );
      await client.query('COMMIT');
      return { ...planned, requestId };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async approveIncrease(actor: AccessContext, requestId: string) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    if (!uuid.test(requestId)) throw new Error('Invalid stock request');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const target = await client.query<{ option_id: string; product_id: string; option_name: string }>(
        `SELECT q.option_id,r.product_id,o.name AS option_name
         FROM stock_change_requests q JOIN product_options o ON o.id=q.option_id
         JOIN product_revisions r ON r.id=o.revision_id WHERE q.id=$1`, [requestId],
      );
      if (!target.rows[0]) throw new Error('Pending stock request required');
      const { option_id: optionId, product_id: productId, option_name: optionName } = target.rows[0];
      await client.query('SELECT id FROM products WHERE id=$1 FOR SHARE', [productId]);
      await client.query('SELECT 1 FROM product_options WHERE id=$1 FOR UPDATE', [optionId]);
      const stock = await client.query<{ on_hand_quantity: number; sellable_quantity: number }>(
        'SELECT on_hand_quantity,sellable_quantity FROM inventory_levels WHERE option_id=$1 FOR UPDATE', [optionId],
      );
      const pending = await client.query<{ target_on_hand: number; status: string }>(
        'SELECT target_on_hand,status FROM stock_change_requests WHERE id=$1 FOR UPDATE', [requestId],
      );
      if (pending.rows[0]?.status !== 'pending' || !stock.rows[0]) throw new Error('Pending stock request required');
      const approved = approveStockIncrease({ onHand: stock.rows[0].on_hand_quantity,
        sellable: stock.rows[0].sellable_quantity }, pending.rows[0].target_on_hand);
      await client.query(
        'UPDATE inventory_levels SET sellable_quantity=$2,updated_at=now() WHERE option_id=$1',
        [optionId, approved.sellable],
      );
      await client.query(
        `UPDATE stock_change_requests SET status='approved',decided_by_account_id=$2,decided_at=now()
         WHERE id=$1`, [requestId, actor.accountId],
      );
      await client.query(
        `INSERT INTO audit_events(actor_account_id,active_role,action,target_type,target_id)
         VALUES ($1,'admin','inventory.increase_approve','stock_change_request',$2)`,
        [actor.accountId, requestId],
      );
      const held = await client.query<{ quantity: number }>(
        `SELECT coalesce(sum(l.quantity),0)::int AS quantity FROM checkout_reservation_lines l
         JOIN checkout_reservations h ON h.id=l.reservation_id
         WHERE l.option_id=$1 AND h.status='ACTIVE' AND h.expires_at>clock_timestamp()`, [optionId],
      );
      // Customers see fully held stock as sold out and may ask for a restock notice then.
      if (stock.rows[0].sellable_quantity <= held.rows[0].quantity &&
          approved.sellable > held.rows[0].quantity) {
        const publicOption = await client.query(
          `SELECT 1 FROM product_publications pub
           JOIN product_revisions r ON r.id=pub.revision_id AND r.status='approved'
           JOIN product_options o ON o.revision_id=r.id
           WHERE pub.product_id=$1 AND o.id=$2 AND NOT EXISTS
             (SELECT 1 FROM product_sale_stop_requests stop
              WHERE stop.product_id=$1 AND stop.status='approved')`,
          [productId, optionId],
        );
        if (publicOption.rowCount) {
          const requests = await client.query<{ id: string; account_id: string }>(
            `SELECT id,account_id FROM restock_subscriptions
             WHERE product_id=$1 AND option_name=$2 AND status='active'
             ORDER BY id FOR UPDATE`, [productId, optionName],
          );
          for (const request of requests.rows) {
            await queueNotificationEvent(client, {
              kind: 'restock_available', sourceEventId: requestId,
              accountId: request.account_id, subscriptionId: request.id,
              subscriptionStatus: 'active', becameSellable: true,
            });
          }
        }
      }
      await client.query('COMMIT');
      return approved;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
