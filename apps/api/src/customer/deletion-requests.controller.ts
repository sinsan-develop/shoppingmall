import { BadRequestException, Controller, ForbiddenException, Get, Header, Inject, Query, Req,
  ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { readToken } from '../auth/controller.js';
import { AuthRepository } from '../auth/repository.js';
import { DatabaseService } from '../db/service.js';
import { listDeletionRequests } from './deletion-requests.js';

@Controller('admin/deletion-requests')
export class AdminDeletionRequestController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() request: { headers: { cookie?: string } }, @Query('page') page: unknown = '1') {
    const token = readToken(request.headers.cookie);
    if (!token) throw new UnauthorizedException();
    const pool = this.database.getPool();
    if (!pool) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'database' });
    const actor = await new AuthRepository(pool).getSession(token);
    if (!actor) throw new UnauthorizedException();
    if (actor.role !== 'admin') throw new ForbiddenException();
    if (typeof page !== 'string' || !/^[1-9]\d{0,5}$/.test(page)) throw new BadRequestException();
    return listDeletionRequests(pool, Number(page));
  }
}
