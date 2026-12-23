import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import { type Cookies, deviceCookie } from '../../kernel/auth/devices.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { DevicesService } from './devices.service.js';
import { DeviceQuery, RegisterDeviceDto } from './dto.js';

/** The longest a browser keeps a cookie. */
const COOKIE_AGE_MS = 400 * 86_400_000;

@ApiTags('devices')
@ApiBearerAuth()
@Controller('api/v1/devices')
export class DevicesController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly devices: DevicesService,
  ) {}

  /** No Idempotency-Key: repeating it changes nothing, and a replay could not carry the cookie. */
  @Post()
  @HttpCode(200)
  @Requires('execution.edit')
  async register(
    @CurrentStaff() staff: Principal,
    @Body() body: RegisterDeviceDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    const { device, credential } = await this.db.withTenant(staff.tenantId, (tx) =>
      this.devices.register(tx, staff, body, request.cookies as Cookies, meta));
    if (credential) {
      response.cookie(deviceCookie(staff.userId), credential, {
        httpOnly: true, secure: this.config.COOKIE_SECURE, sameSite: 'strict', path: '/api/v1',
        maxAge: COOKIE_AGE_MS,
      });
    }
    return device;
  }

  @Get()
  @Requires('device.revoke')
  list(@CurrentStaff() staff: Principal, @Query() query: DeviceQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.devices.list(tx, query));
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @Requires('device.revoke')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  revoke(
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.devices.revoke(tx, staff, id, meta));
  }
}
