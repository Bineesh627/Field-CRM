import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import type { Response } from 'express';
import { Authenticated, CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { RequestMeta } from '../../kernel/request.js';
import { CreateTaxRateDto, UpdateSettingsDto, UpdateTaxRateDto } from './dto.js';
import { SettingsService } from './settings.service.js';

@ApiTags('settings')
@ApiBearerAuth()
@Controller('api/v1')
export class SettingsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly settings: SettingsService,
  ) {}

  @Get('settings')
  @Requires('settings.manage')
  get(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.settings.get(tx, staff.tenantId));
  }

  @Patch('settings')
  @Requires('settings.manage')
  update(
    @CurrentStaff() staff: Principal,
    @Body() body: UpdateSettingsDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.settings.update(tx, staff, body, meta));
  }

  @Get('tax-rates')
  @Requires('settings.manage')
  taxRates(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.settings.listTaxRates(tx));
  }

  @Get('tax-rates/active')
  @Authenticated()
  activeTaxRates(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.settings.activeTaxRates(tx));
  }

  @Post('tax-rates')
  @Requires('settings.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async createTaxRate(
    @CurrentStaff() staff: Principal,
    @Body() body: CreateTaxRateDto,
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.idempotency.run(
      {
        tenantId: staff.tenantId,
        principalId: staff.userId,
        key,
        method: 'POST',
        path: '/api/v1/tax-rates',
        body,
      },
      async (tx) => ({
        status: 201,
        body: await this.settings.createTaxRate(tx, staff, body, meta),
      }),
    );
    if (result.replayed) response.setHeader('Idempotent-Replay', 'true');
    response.status(result.status);
    return result.body;
  }

  @Patch('tax-rates/:id')
  @Requires('settings.manage')
  updateTaxRate(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateTaxRateDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.settings.updateTaxRate(tx, staff, id, body, meta),
    );
  }
}
