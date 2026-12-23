import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { PageQuery } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { PlaceHoldDto } from './dto.js';
import { ErasureService } from './erasure.service.js';

@ApiTags('privacy')
@ApiBearerAuth()
@Controller('api/v1')
export class PrivacyController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly erasure: ErasureService,
  ) {}

  @Get('erasures')
  @Requires('customer.erase')
  list(@CurrentStaff() staff: Principal, @Query() query: PageQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.erasure.list(tx, query));
  }

  @Get('customers/:id/erasure')
  @Requires('customer.erase')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.erasure.get(tx, staff, id));
  }

  /** Nothing is erased yet: it waits seven days and can be cancelled until then. */
  @Post('customers/:id/erasure')
  @Requires('customer.erase')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  request(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.erasure.request(tx, staff, id, meta));
  }

  @Post('customers/:id/erasure/cancel')
  @HttpCode(200)
  @Requires('customer.erase')
  cancel(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.erasure.cancel(tx, staff, id, meta));
  }

  @Post('customers/:id/hold')
  @HttpCode(200)
  @Requires('customer.erase')
  hold(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: PlaceHoldDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.erasure.hold(tx, staff, id, body, meta));
  }

  @Post('customers/:id/hold/lift')
  @HttpCode(200)
  @Requires('customer.erase')
  lift(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.erasure.lift(tx, staff, id, meta));
  }
}
