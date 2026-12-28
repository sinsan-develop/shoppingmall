import type { Pool } from 'pg';
import { canAccess, type AccessContext } from '../access.js';
import type { ImageQuarantine } from './image-quarantine.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request time the operator was shown; `undefined` when the caller does not send one. */
function shownTime(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new Error('Invalid proposal time');
  return time;
}

/** A reopened revision keeps its id, so a decision must name the submission it was made on. */
function requireShownProposal(row: { proposed_at: Date; reviewed_at: Date | null }, shown: number | undefined) {
  if (shown === undefined ? row.reviewed_at !== null : row.proposed_at.getTime() !== shown) {
    throw new Error('Proposal changed');
  }
}

/** Operator review queue. Rejection never changes the currently published revision. */
export class ProductReviews {
  constructor(private readonly pool: Pool) {}

  async approve(actor: AccessContext, revisionId: string, store: ImageQuarantine,
    scan: (bytes: Buffer) => Promise<void>, proposedAt?: unknown) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    if (!uuid.test(revisionId)) throw new Error('Invalid proposal target');
    const shown = shownTime(proposedAt);
    const pending = await this.pool.query<{ product_id: string; seller_id: string }>(
      `SELECT r.product_id,p.seller_id FROM product_revisions r JOIN products p ON p.id=r.product_id
       WHERE r.id=$1 AND r.status='pending'`, [revisionId],
    );
    if (!pending.rows[0]) throw new Error('Pending proposal required');
    const images = await this.pool.query<{
      id: string; object_key: string; purpose: string; mime_type: string; size_bytes: number;
    }>(
      `SELECT id,object_key,purpose,mime_type,size_bytes FROM product_images
       WHERE revision_id=$1 ORDER BY id`, [revisionId],
    );
    if (images.rows.filter((image) => image.purpose === 'thumbnail').length !== 1) {
      throw new Error('One thumbnail required');
    }
    try {
      for (const image of images.rows) {
        if (image.mime_type !== 'image/webp') throw new Error('Invalid image');
        const bytes = await store.read(image.object_key);
        if (bytes.length !== image.size_bytes) throw new Error('Invalid image');
        await scan(bytes);
      }
    } catch (error) {
      // A rejection and reopening during the scan can remove the file; report that instead of a missing image.
      const current = await this.pool.query<{ status: string; proposed_at: Date; reviewed_at: Date | null }>(
        'SELECT status,proposed_at,reviewed_at FROM product_revisions WHERE id=$1', [revisionId],
      );
      if (current.rows[0]?.status !== 'pending') throw new Error('Pending proposal required');
      requireShownProposal(current.rows[0], shown);
      throw error;
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize publication with reservation start/release and draft changes, which all lock the product first.
      await client.query('SELECT id FROM products WHERE id=$1 FOR UPDATE', [pending.rows[0].product_id]);
      const locked = await client.query<{ status: string; product_id: string; seller_id: string;
        proposed_at: Date; reviewed_at: Date | null }>(
        `SELECT r.status,r.product_id,p.seller_id,r.proposed_at,r.reviewed_at FROM product_revisions r
         JOIN products p ON p.id=r.product_id WHERE r.id=$1 FOR UPDATE OF r`, [revisionId],
      );
      if (locked.rows[0]?.status !== 'pending') throw new Error('Pending proposal required');
      requireShownProposal(locked.rows[0], shown);
      const currentImages = await client.query<{
        id: string; object_key: string; purpose: string; mime_type: string; size_bytes: number;
      }>(
        `SELECT id,object_key,purpose,mime_type,size_bytes FROM product_images
         WHERE revision_id=$1 ORDER BY id`, [revisionId],
      );
      if (JSON.stringify(currentImages.rows) !== JSON.stringify(images.rows)) throw new Error('Image set changed');
      const options = await client.query('SELECT 1 FROM product_options WHERE revision_id=$1 LIMIT 1', [revisionId]);
      if (!options.rowCount) throw new Error('Option required');
      const published = await client.query<{ revision_id: string }>(
        'SELECT revision_id FROM product_publications WHERE product_id=$1 FOR UPDATE',
        [locked.rows[0].product_id],
      );
      if (published.rows[0]) {
        const active = await client.query(
          `SELECT 1 FROM checkout_reservation_lines l
           JOIN checkout_reservations h ON h.id=l.reservation_id
           JOIN product_options o ON o.id=l.option_id
           WHERE o.revision_id=$1 AND h.status='ACTIVE' AND h.expires_at>clock_timestamp()
           LIMIT 1`, [published.rows[0].revision_id]);
        if (active.rowCount) throw new Error('Active product reservation');
        const oldOptions = await client.query<{ id: string; name: string }>(
          'SELECT id,name FROM product_options WHERE revision_id=$1 ORDER BY id FOR UPDATE',
          [published.rows[0].revision_id],
        );
        const newOptions = await client.query<{ id: string; name: string }>(
          'SELECT id,name FROM product_options WHERE revision_id=$1 ORDER BY id FOR UPDATE', [revisionId],
        );
        const newStock = await client.query(
          'SELECT 1 FROM inventory_levels WHERE option_id=ANY($1::uuid[]) LIMIT 1',
          [newOptions.rows.map((option) => option.id)],
        );
        if (newStock.rowCount) throw new Error('Revision stock must start empty');
        for (const oldOption of oldOptions.rows) {
          const replacement = newOptions.rows.find((option) => option.name === oldOption.name);
          const stock = await client.query<{ on_hand_quantity: number; sellable_quantity: number }>(
            'SELECT on_hand_quantity,sellable_quantity FROM inventory_levels WHERE option_id=$1 FOR UPDATE',
            [oldOption.id],
          );
          if (!replacement) {
            if (stock.rows[0] && (stock.rows[0].on_hand_quantity > 0 || stock.rows[0].sellable_quantity > 0)) {
              throw new Error('Cannot remove option with stock');
            }
            continue;
          }
          if (stock.rows[0]) {
            await client.query(
              `INSERT INTO inventory_levels(option_id,on_hand_quantity,sellable_quantity)
               VALUES ($1,$2,$3)`,
              [replacement.id, stock.rows[0].on_hand_quantity, stock.rows[0].sellable_quantity],
            );
          }
        }
        await client.query(
          `UPDATE stock_change_requests SET status='superseded',decided_at=now()
           WHERE option_id=ANY($1::uuid[]) AND status='pending'`,
          [oldOptions.rows.map((option) => option.id)],
        );
      }
      await client.query(
        `UPDATE product_revisions SET status='approved',reviewed_by_account_id=$2,
         reviewed_at=now(),review_reason=NULL WHERE id=$1`, [revisionId, actor.accountId],
      );
      await client.query(
        `INSERT INTO product_publications(product_id,revision_id,published_by_account_id)
         VALUES ($1,$2,$3) ON CONFLICT (product_id) DO UPDATE
         SET revision_id=EXCLUDED.revision_id,published_by_account_id=EXCLUDED.published_by_account_id,
             published_at=now()`, [locked.rows[0].product_id, revisionId, actor.accountId],
      );
      await client.query(
        `INSERT INTO audit_events(actor_account_id,active_role,seller_id,action,target_type,target_id)
         VALUES ($1,'admin',$2,'product.proposal_approve','product_revision',$3)`,
        [actor.accountId, locked.rows[0].seller_id, revisionId],
      );
      await client.query('COMMIT');
      return { productId: locked.rows[0].product_id, revisionId, status: 'approved' as const };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  async listImages(actor: AccessContext, revisionId: string) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    if (!uuid.test(revisionId)) throw new Error('Invalid proposal target');
    const proposal = await this.pool.query('SELECT 1 FROM product_revisions WHERE id=$1 AND status=$2',
      [revisionId, 'pending']);
    if (!proposal.rowCount) throw new Error('Pending proposal required');
    const images = await this.pool.query<{
      id: string; purpose: 'thumbnail' | 'detail'; mimeType: string; sizeBytes: number; displayOrder: number;
    }>(
      `SELECT id,purpose,mime_type AS "mimeType",size_bytes AS "sizeBytes",display_order AS "displayOrder"
       FROM product_images WHERE revision_id=$1 ORDER BY display_order,id`, [revisionId],
    );
    return images.rows;
  }

  async readImage(actor: AccessContext, revisionId: string, imageId: string, store: ImageQuarantine) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    if (!uuid.test(revisionId) || !uuid.test(imageId)) throw new Error('Invalid image target');
    const image = await this.pool.query<{ object_key: string }>(
      `SELECT i.object_key FROM product_images i JOIN product_revisions r ON r.id=i.revision_id
       WHERE r.id=$1 AND i.id=$2 AND r.status='pending'`, [revisionId, imageId],
    );
    if (!image.rows[0]) throw new Error('Pending image not found');
    return store.read(image.rows[0].object_key);
  }

  async listPending(actor: AccessContext) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    const result = await this.pool.query<{
      productId: string; revisionId: string; title: string; description: string;
      originLabel: string; shippingMode: string; options: { name: string; priceWon: number }[];
      thumbnailCount: number; detailImageCount: number; sellerId: string;
      sellerName: string; proposedAt: Date; proposedByAccountId: string;
    }>(
      `SELECT p.id AS "productId",r.id AS "revisionId",r.title,s.id AS "sellerId",
              s.display_name AS "sellerName",r.proposed_at AS "proposedAt",
              r.proposed_by_account_id AS "proposedByAccountId",r.description,
              r.origin_label AS "originLabel",r.shipping_mode AS "shippingMode",
              COALESCE((SELECT json_agg(json_build_object('name',o.name,'priceWon',o.price_won)
                ORDER BY o.display_order,o.id) FROM product_options o WHERE o.revision_id=r.id),'[]'::json) AS options,
              (SELECT count(*)::int FROM product_images i WHERE i.revision_id=r.id AND i.purpose='thumbnail') AS "thumbnailCount",
              (SELECT count(*)::int FROM product_images i WHERE i.revision_id=r.id AND i.purpose='detail') AS "detailImageCount"
       FROM product_revisions r JOIN products p ON p.id=r.product_id JOIN sellers s ON s.id=p.seller_id
       WHERE r.status='pending' ORDER BY r.proposed_at,r.id LIMIT 100`,
    );
    return result.rows;
  }

  async reject(actor: AccessContext, revisionId: string, reason: string, proposedAt?: unknown) {
    if (!canAccess(actor, 'approve-proposal', {})) throw new Error('Forbidden');
    if (!uuid.test(revisionId)) throw new Error('Invalid proposal target');
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
      throw new Error('Review reason required');
    }
    const shown = shownTime(proposedAt);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const pending = await client.query<{ status: string; seller_id: string; product_id: string;
        proposed_at: Date; reviewed_at: Date | null }>(
        `SELECT r.status,p.seller_id,p.id AS product_id,r.proposed_at,r.reviewed_at FROM product_revisions r
         JOIN products p ON p.id=r.product_id WHERE r.id=$1 FOR UPDATE OF r`, [revisionId],
      );
      if (pending.rows[0]?.status !== 'pending') throw new Error('Pending proposal required');
      requireShownProposal(pending.rows[0], shown);
      await client.query(
        `UPDATE product_revisions SET status='rejected',reviewed_by_account_id=$1,
          reviewed_at=now(),review_reason=$2 WHERE id=$3`,
        [actor.accountId, reason.trim(), revisionId],
      );
      await client.query(
        `INSERT INTO audit_events(actor_account_id,active_role,seller_id,action,target_type,target_id)
         VALUES ($1,'admin',$2,'product.proposal_reject','product_revision',$3)`,
        [actor.accountId, pending.rows[0].seller_id, revisionId],
      );
      await client.query('COMMIT');
      return { revisionId, status: 'rejected' as const };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
