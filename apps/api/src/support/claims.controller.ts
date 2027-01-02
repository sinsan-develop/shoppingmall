import { BadRequestException, Body, ConflictException, Controller, ForbiddenException,
  Get, Header, HttpCode, Inject, NotFoundException, Param, PayloadTooLargeException,
  Post, Query, Req, ServiceUnavailableException, StreamableFile,
  UnauthorizedException } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { readToken, requireOrigin } from '../auth/controller.js';
import { AuthRepository } from '../auth/repository.js';
import { ImageQuarantine } from '../catalog/image-quarantine.js';
import { DatabaseService } from '../db/service.js';
import { executeMockRefundCase, requireLocalMockRefund } from '../refunds/mock-execution.js';
import { addClaimEvidence, approveClaim, createClaim, getClaim, listClaims, parseClaimPageQuery,
  readClaimEvidence, rejectClaim, replyToClaim } from './claims.js';

type RequestHeaders = { headers: { cookie?: string; origin?: string; 'idempotency-key'?: string };
  socket?: { localAddress?: string } };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function poolOrUnavailable(database: DatabaseService): Pool {
  const pool = database.getPool();
  if (!pool) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'database' });
  return pool;
}

function claimBody(value: unknown) {
  const keys = ['orderId','shipmentOrderId','optionId','kind','reasonCode','reason','quantity'];
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException({ status: 'invalid_support' });
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !keys.includes(key)) ||
      keys.some((key) => body[key] === undefined) ||
      keys.slice(0, 6).some((key) => typeof body[key] !== 'string') ||
      !Number.isSafeInteger(body.quantity))
    throw new BadRequestException({ status: 'invalid_support' });
  return body as { orderId: string; shipmentOrderId: string; optionId: string;
    kind: string; reasonCode: string; reason: string; quantity: number };
}

async function context(database: DatabaseService, request: RequestHeaders,
  role: 'customer' | 'seller' | 'admin') {
  const token = readToken(request.headers.cookie);
  if (!token) throw new UnauthorizedException();
  const pool = poolOrUnavailable(database);
  const actor = await new AuthRepository(pool).getSession(token);
  if (!actor) throw new UnauthorizedException();
  if (actor.role !== role || (role === 'seller' && !actor.sellerId))
    throw new ForbiddenException();
  return { pool, actor };
}

export async function handle<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message === 'Invalid support request')
      throw new BadRequestException({ status: 'invalid_support' });
    if (message === 'Support unavailable') throw new NotFoundException();
    if (message === 'Support conflict')
      throw new ConflictException({ status: 'support_conflict' });
    if (message === 'Support claim decided')
      throw new ConflictException({ status: 'support_conflict', reason: 'Claim already decided' });
    if (message === 'Support image limit')
      throw new ConflictException({ status: 'image_limit' });
    if (['Image too large','Image dimensions exceeded'].includes(message))
      throw new PayloadTooLargeException();
    if (['Unsupported image','Image MIME mismatch','Invalid image container',
      'Invalid image','Invalid image size'].includes(message))
      throw new BadRequestException({ status: 'invalid_image' });
    if (message === 'Support evidence unavailable')
      throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'claim_evidence' });
    if (message === 'Support refund unavailable')
      throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'refund_provider' });
    if (['Refund unavailable','Refund attempt unavailable','Refund event unavailable'].includes(message))
      throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'refund_event' });
    if (['Refund conflict','Refund event conflict'].includes(message))
      throw new ConflictException({ status: 'support_conflict' });
    throw error;
  }
}

function localClaimStore(): ImageQuarantine | undefined {
  if (process.env.NODE_ENV === 'production' || process.env.ENABLE_LOCAL_UPLOAD !== '1' ||
      !['127.0.0.1','::1','localhost'].includes(process.env.API_HOST ?? '127.0.0.1') ||
      !process.env.SHOPPINGMALL_UPLOAD_ROOT) return undefined;
  try { return new ImageQuarantine(process.env.SHOPPINGMALL_UPLOAD_ROOT); }
  catch { return undefined; }
}

@Controller('customer/support/claims')
export class CustomerSupportClaimController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: RequestHeaders, @Query() query: Record<string, unknown>) {
    const { pool, actor } = await context(this.database, request, 'customer');
    return handle(() => listClaims(pool, 'customer', actor.accountId,
      undefined, parseClaimPageQuery(query)));
  }

  @Get(':claimId')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Req() request: RequestHeaders, @Param('claimId') claimId: string) {
    const { pool, actor } = await context(this.database, request, 'customer');
    const claim = await handle(() => getClaim(pool, 'customer', actor.accountId,
      undefined, claimId));
    if (!claim) throw new NotFoundException();
    return claim;
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async create(@Req() request: RequestHeaders, @Body() value: unknown) {
    requireOrigin(request);
    const { pool, actor } = await context(this.database, request, 'customer');
    const key = request.headers['idempotency-key'];
    if (!key || !uuid.test(key)) throw new BadRequestException({ status: 'invalid_support' });
    const body = claimBody(value);
    return handle(() => createClaim(pool, { ...body, customerAccountId: actor.accountId,
      idempotencyKey: key }));
  }

  @Post(':claimId/evidence')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async addEvidence(@Req() request: IncomingMessage, @Param('claimId') claimId: string) {
    requireOrigin(request);
    const { pool, actor } = await context(this.database, request, 'customer');
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !uuid.test(key))
      throw new BadRequestException({ status: 'invalid_support' });
    const store = localClaimStore();
    if (!store) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'upload_store' });
    const mimeType = request.headers['content-type'];
    if (typeof mimeType !== 'string' ||
        !['image/png','image/jpeg','image/webp'].includes(mimeType))
      throw new BadRequestException({ status: 'invalid_image_headers' });
    if (Number(request.headers['content-length'] ?? 0) > 5 * 1024 * 1024)
      throw new PayloadTooLargeException();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > 5 * 1024 * 1024) throw new PayloadTooLargeException();
      chunks.push(bytes);
    }
    return handle(() => addClaimEvidence(pool, { claimId,
      customerAccountId: actor.accountId, idempotencyKey: key,
      bytes: Buffer.concat(chunks, size), mimeType, store }));
  }

  @Get(':claimId/evidence/:evidenceId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async evidence(@Req() request: RequestHeaders, @Param('claimId') claimId: string,
    @Param('evidenceId') evidenceId: string) {
    const { pool, actor } = await context(this.database, request, 'customer');
    const store = localClaimStore();
    if (!store) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'upload_store' });
    const bytes = await handle(() => readClaimEvidence(pool, { claimId,evidenceId,
      actorRole: 'customer',actorAccountId: actor.accountId,store }));
    return new StreamableFile(bytes, { type: 'image/webp' });
  }
}

@Controller('seller/support/claims')
export class SellerSupportClaimController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: RequestHeaders, @Query() query: Record<string, unknown>) {
    const { pool, actor } = await context(this.database, request, 'seller');
    return handle(() => listClaims(pool, 'seller', actor.accountId,
      actor.sellerId!, parseClaimPageQuery(query)));
  }

  @Get(':claimId')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Req() request: RequestHeaders, @Param('claimId') claimId: string) {
    const { pool, actor } = await context(this.database, request, 'seller');
    const claim = await handle(() => getClaim(pool, 'seller', actor.accountId,
      actor.sellerId!, claimId));
    if (!claim) throw new NotFoundException();
    return claim;
  }

  @Post(':claimId/replies')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async reply(@Req() request: RequestHeaders, @Param('claimId') claimId: string,
    @Body() value: unknown) {
    requireOrigin(request);
    const { pool, actor } = await context(this.database, request, 'seller');
    const key = request.headers['idempotency-key'];
    if (!key || !uuid.test(key) || !value || typeof value !== 'object' ||
        Array.isArray(value) || Object.keys(value).join(',') !== 'body' ||
        typeof (value as Record<string, unknown>).body !== 'string')
      throw new BadRequestException({ status: 'invalid_support' });
    return handle(() => replyToClaim(pool, { claimId, sellerId: actor.sellerId!,
      actorAccountId: actor.accountId, body: (value as { body: string }).body,
      idempotencyKey: key }));
  }

  @Get(':claimId/evidence/:evidenceId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async evidence(@Req() request: RequestHeaders, @Param('claimId') claimId: string,
    @Param('evidenceId') evidenceId: string) {
    const { pool, actor } = await context(this.database, request, 'seller');
    const store = localClaimStore();
    if (!store) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'upload_store' });
    const bytes = await handle(() => readClaimEvidence(pool, { claimId,evidenceId,
      actorRole: 'seller',actorAccountId: actor.accountId,sellerId: actor.sellerId!,store }));
    return new StreamableFile(bytes, { type: 'image/webp' });
  }
}

@Controller('admin/support/claims')
export class AdminSupportClaimController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: RequestHeaders, @Query() query: Record<string, unknown>) {
    const { pool, actor } = await context(this.database, request, 'admin');
    return handle(() => listClaims(pool, 'admin', actor.accountId,
      undefined, parseClaimPageQuery(query, true)));
  }

  @Get(':claimId')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Req() request: RequestHeaders, @Param('claimId') claimId: string) {
    const { pool, actor } = await context(this.database, request, 'admin');
    const claim = await handle(() => getClaim(pool, 'admin', actor.accountId,
      undefined, claimId));
    if (!claim) throw new NotFoundException();
    return claim;
  }

  @Post(':claimId/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async decide(@Req() request: RequestHeaders, @Param('claimId') claimId: string,
    @Body() value: unknown) {
    requireOrigin(request);
    const { pool, actor } = await context(this.database, request, 'admin');
    const key = request.headers['idempotency-key'];
    if (!key || !uuid.test(key) || !value || typeof value !== 'object' ||
        Array.isArray(value) || Object.keys(value).sort().join(',') !== 'decision,reason,version')
      throw new BadRequestException({ status: 'invalid_support' });
    const body = value as { decision?: unknown; reason?: unknown; version?: unknown };
    if (!['approve','reject'].includes(String(body.decision)) ||
        typeof body.reason !== 'string' || !Number.isInteger(body.version) ||
        Number(body.version) < 1)
      throw new BadRequestException({ status: 'invalid_support' });
    const input = { claimId,adminAccountId: actor.accountId,
      reason: body.reason,version: body.version as number,idempotencyKey: key };
    if (body.decision === 'reject') return handle(() => rejectClaim(pool, input));
    requireLocalMockRefund(request);
    const reserved = await handle(() => approveClaim(pool, input));
    if (reserved.status !== 'REFUND_PROCESSING') return reserved;
    const linked = (await pool.query<{ id: string }>(`SELECT id FROM refund_cases
      WHERE post_shipment_claim_id=$1 AND decision_by=$2`,
    [claimId,actor.accountId])).rows[0];
    if (!linked) throw new ServiceUnavailableException({ status: 'unavailable',
      dependency: 'refund_case' });
    await handle(() => executeMockRefundCase(pool, linked.id));
    const finalClaim = await handle(() => getClaim(pool, 'admin',actor.accountId,
      undefined,claimId));
    if (!finalClaim) throw new NotFoundException();
    return { ...finalClaim,attemptId: reserved.attemptId };
  }

  @Post(':claimId/refund-resume')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async resumeRefund(@Req() request: RequestHeaders, @Param('claimId') claimId: string) {
    requireOrigin(request);
    const { pool, actor } = await context(this.database, request, 'admin');
    requireLocalMockRefund(request);
    if (!uuid.test(claimId)) throw new BadRequestException({ status: 'invalid_support' });
    const claim = await handle(() => getClaim(pool, 'admin', actor.accountId,
      undefined, claimId));
    if (!claim) throw new NotFoundException();
    const linked = (await pool.query<{ id: string; status: string }>(`SELECT c.id,c.status
      FROM refund_cases c JOIN support_claims s ON s.id=c.post_shipment_claim_id
      WHERE s.id=$1 AND s.decision_by IS NOT NULL AND c.decision_by=s.decision_by
        AND c.checkout_order_id=s.checkout_order_id
        AND c.shipment_order_id=s.shipment_order_id
        AND c.requester_account_id=s.customer_account_id
        AND c.goods_refund_won=s.goods_refund_won AND c.shipping_refund_won=0
        AND c.total_refund_won=s.goods_refund_won`, [claimId])).rows[0];
    if (!linked) throw new ConflictException({ status: 'support_conflict' });
    if (claim.status === 'REFUNDED' && linked.status === 'REFUNDED') return claim;
    if (claim.status !== 'REFUND_PROCESSING' || linked.status !== 'PROCESSING')
      throw new ConflictException({ status: 'support_conflict' });
    await handle(() => executeMockRefundCase(pool, linked.id));
    const finalClaim = await handle(() => getClaim(pool, 'admin', actor.accountId,
      undefined, claimId));
    if (!finalClaim) throw new NotFoundException();
    return finalClaim;
  }

  @Get(':claimId/evidence/:evidenceId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-site')
  async evidence(@Req() request: RequestHeaders, @Param('claimId') claimId: string,
    @Param('evidenceId') evidenceId: string) {
    const { pool, actor } = await context(this.database, request, 'admin');
    const store = localClaimStore();
    if (!store) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'upload_store' });
    const bytes = await handle(() => readClaimEvidence(pool, { claimId,evidenceId,
      actorRole: 'admin',actorAccountId: actor.accountId,store }));
    return new StreamableFile(bytes, { type: 'image/webp' });
  }
}
