import { Body, Controller, Header, HttpCode, HttpException, Inject, Post, Req } from '@nestjs/common';
import type { PgMockRequest } from './pg-mock-gate.js';
import { PgMockError } from './pg-mock-registry.js';
import { PgMockService } from './pg-mock-service.js';

async function safe<T>(run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) {
    const { status, detail } = error instanceof PgMockError ? error : new PgMockError(503);
    throw new HttpException(detail, status);
  }
}

@Controller('payments/pg-mock')
export class PgMockController {
  constructor(@Inject(PgMockService) private readonly service: PgMockService) {}
  @Post('start') @HttpCode(200) @Header('Cache-Control', 'no-store')
  start(@Body() body: unknown, @Req() request: PgMockRequest) { return safe(() => this.service.start(body, request)); }
  @Post('decision') @HttpCode(200) @Header('Cache-Control', 'no-store')
  decision(@Body() body: unknown, @Req() request: PgMockRequest) { return safe(() => this.service.decision(body, request)); }
  @Post('complete') @HttpCode(200) @Header('Cache-Control', 'no-store')
  complete(@Body() body: unknown, @Req() request: PgMockRequest) { return safe(() => this.service.complete(body, request)); }
  @Post('cancel') @HttpCode(200) @Header('Cache-Control', 'no-store')
  cancel(@Body() body: unknown, @Req() request: PgMockRequest) { return safe(() => this.service.cancel(body, request)); }
  @Post('reconcile') @HttpCode(200) @Header('Cache-Control', 'no-store')
  reconcile(@Body() body: unknown, @Req() request: PgMockRequest) { return safe(() => this.service.reconcile(body, request)); }
}
