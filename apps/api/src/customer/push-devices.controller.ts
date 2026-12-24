import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException,
  Get, Inject, NotFoundException, Param, Post, Req, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { readToken, requireOrigin } from '../auth/controller.js';
import { AuthRepository } from '../auth/repository.js';
import { DatabaseService } from '../db/service.js';
import { readPushKey } from '../notifications/push-config.js';
import { listPushDevices, registerPushDevice, removePushDevice } from './push-devices.js';

type RequestHeaders = { headers: { cookie?: string; origin?: string } };

function rethrow(error: unknown): never {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Invalid push device') throw new BadRequestException();
  if (message === 'Session unavailable') throw new UnauthorizedException();
  if (message === 'Push device unavailable') throw new NotFoundException();
  if (message === 'Push device conflict') throw new ConflictException();
  throw error;
}

@Controller('customer/push-devices')
export class CustomerPushDeviceController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  private async context(request: RequestHeaders) {
    const token = readToken(request.headers.cookie);
    if (!token) throw new UnauthorizedException();
    const pool = this.database.getPool();
    if (!pool) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'database' });
    const actor = await new AuthRepository(pool).getSession(token);
    if (!actor) throw new UnauthorizedException();
    if (actor.role !== 'customer') throw new ForbiddenException();
    return { actor, pool, token };
  }

  @Get()
  async list(@Req() request: RequestHeaders) {
    const { actor, pool, token } = await this.context(request);
    return { available: readPushKey(process.env) !== null, devices: await listPushDevices(pool, actor, token) };
  }

  @Post()
  async register(@Req() request: RequestHeaders, @Body() body: unknown) {
    requireOrigin(request);
    const { actor, pool, token } = await this.context(request);
    const key = readPushKey(process.env);
    if (!key) throw new ServiceUnavailableException({ status: 'unavailable', dependency: 'push' });
    try { return await registerPushDevice(pool, actor, token, key, body); } catch (error) { rethrow(error); }
  }

  @Delete(':deviceId')
  async remove(@Req() request: RequestHeaders, @Param('deviceId') deviceId: string) {
    requireOrigin(request);
    const { actor, pool } = await this.context(request);
    try { return await removePushDevice(pool, actor, deviceId); } catch (error) { rethrow(error); }
  }
}
