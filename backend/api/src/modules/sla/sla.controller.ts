import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { CalendarDto, CreatePolicyDto, SlaQuery, UpdatePolicyDto } from './dto.js';
import { SlaService } from './sla.service.js';

@ApiTags('sla')
@ApiBearerAuth()
@Controller('api/v1/sla')
export class SlaController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly sla: SlaService,
  ) {}

  @Get('policies')
  @Requires('sla.view')
  policies(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.sla.policies(tx));
  }

  @Post('policies')
  @Requires('sla.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  create(
    @Body() body: CreatePolicyDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.sla.createPolicy(tx, staff, body, meta));
  }

  @Patch('policies/:id')
  @Requires('sla.manage')
  update(
    @CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdatePolicyDto, @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.sla.updatePolicy(tx, staff, id, body, meta));
  }

  @Get('calendar')
  @Requires('sla.view')
  calendar(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.sla.calendar(tx, staff.tenantId));
  }

  @Put('calendar')
  @Requires('sla.manage')
  setCalendar(@CurrentStaff() staff: Principal, @Body() body: CalendarDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.sla.setCalendar(tx, staff, body, meta));
  }

  @Get('jobs')
  @Requires('sla.view')
  jobs(@CurrentStaff() staff: Principal, @Query() query: SlaQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.sla.list(tx, query));
  }

  /** `sla` is null for a job that has no clock. */
  @Get('jobs/:id')
  @Requires('sla.view')
  job(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, async (tx) => ({ sla: await this.sla.forJob(tx, id) }));
  }
}
