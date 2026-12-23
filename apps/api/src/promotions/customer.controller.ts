import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpException, Inject,
  NotFoundException, Param, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { readToken, requireOrigin } from '../auth/controller.js';
import { AuthRepository } from '../auth/repository.js';
import { DatabaseService } from '../db/service.js';
import { CustomerPromotionService, PromotionConflict } from './customer-service.js';

type RequestHeaders = { headers: { cookie?: string; origin?: string } };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('customer')
export class CustomerPromotionController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  private async context(request: RequestHeaders) {
    const token = readToken(request.headers.cookie);
    if (!token) throw new UnauthorizedException();
    const pool = this.database.getPool();
    if (!pool) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'database' });
    const actor = await new AuthRepository(pool).getSession(token);
    if (!actor) throw new UnauthorizedException();
    if (actor.role !== 'customer') throw new ForbiddenException();
    return { accountId: actor.accountId, service: new CustomerPromotionService(pool) };
  }

  @Get('promotions/coupons')
  async coupons(@Req() request: RequestHeaders) {
    const { accountId, service } = await this.context(request);
    return service.list(accountId);
  }

  @Post('checkout/reservations/:id/promotions/quote')
  async quote(@Req() request: RequestHeaders, @Param('id') id: string, @Body() body: unknown) {
    requireOrigin(request);
    const { accountId, service } = await this.context(request);
    if (!uuid.test(id)) throw new BadRequestException({ status: 'invalid_reservation_id' });
    try { return await service.quote(accountId, id, body); }
    catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (['Invalid promotion selection', 'Invalid coupon selector', 'Invalid shipping support'].includes(message))
        throw new BadRequestException({ status: 'invalid_promotion_selection', reason: message });
      if (message === 'Promotion unavailable') throw new NotFoundException();
      if (message === 'Promotion code limited') throw new HttpException({ status: 'promotion_code_limited' }, 429);
      if (error instanceof PromotionConflict) throw new ConflictException({ status: 'promotion_quote_conflict',
        reason: error.reason, shipmentKey: error.shipmentKey,
        ...(error.minimumWon === undefined ? {} : { minimumWon: error.minimumWon }) });
      if (message === 'Reservation unavailable' || message === 'Reserved product changed')
        throw new ConflictException({ status: 'promotion_quote_conflict', shipmentKey: null,
          reason: message === 'Reservation unavailable' ? 'reservation' : 'product' });
      throw error;
    }
  }
}
