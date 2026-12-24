import { readFileSync } from 'node:fs';

/** 현재 코드를 실행하는 시험은 저장소의 이전 단계를 모두 적용한 DB에서만 의미가 있다. */
export function currentMigrationCount() {
  const journal = new URL('../migrations/meta/_journal.json', import.meta.url);
  return JSON.parse(readFileSync(journal, 'utf8')).entries.length;
}

/** Run S3.3 DB tests only after all additive order relations exist, before any QA seed. */
export async function skipWithoutOrderSchema(context, pool,
  strict = process.env.S3_ORDER_SCHEMA_REQUIRED === '1') {
  const result = await pool.query(`SELECT
    to_regclass('public.checkout_orders') IS NOT NULL AND
    to_regclass('public.shipment_orders') IS NOT NULL AND
    to_regclass('public.shipment_order_lines') IS NOT NULL AND
    to_regclass('public.order_promotion_allocations') IS NOT NULL AND
    to_regclass('public.order_status_events') IS NOT NULL AS ready`);
  if (result.rows[0]?.ready) return false;
  const reason = 'S3 order migration 0012 not applied';
  if (strict) throw new Error(reason);
  context.skip(reason);
  return true;
}

/** S5 readiness is independent of S3 so older order tests retain their contract. */
export async function skipWithoutFulfillmentSchema(context, pool,
  strict = process.env.S5_FULFILLMENT_SCHEMA_REQUIRED === '1') {
  const result = await pool.query(`SELECT
    to_regclass('public.fulfillment_settings') IS NOT NULL AND
    to_regclass('public.shipment_fulfillments') IS NOT NULL AND
    to_regclass('public.shipment_fulfillment_events') IS NOT NULL AS ready`);
  if (result.rows[0]?.ready) return false;
  const reason = 'S5 fulfillment migration 0015 not applied';
  if (strict) throw new Error(reason);
  context.skip(reason);
  return true;
}

/** A policy-changing QA test must target one explicitly identified disposable server. */
export async function assertOrderMutationQaTarget(pool, expectedSystemId) {
  if (!/^\d{10,}$/.test(expectedSystemId ?? '')) throw new Error('Expected isolated S3 QA database');
  const result = await pool.query(`SELECT system_identifier::text AS "systemId",
    current_database() AS "databaseName" FROM pg_control_system()`);
  const row = result.rows[0];
  if (row?.systemId !== expectedSystemId || row?.databaseName !== 'shoppingmall')
    throw new Error('Expected isolated S3 QA database');
}
