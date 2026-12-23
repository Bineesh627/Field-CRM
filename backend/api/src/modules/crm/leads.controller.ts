import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { PageQuery } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import {
  AssignLeadDto, ConvertLeadDto, CreateLeadDto, FollowUpDto, LeadActivityDto, LeadQuery, UpdateLeadDto,
} from './dto.js';
import { LeadsService } from './leads.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('leads')
@ApiBearerAuth()
@Controller('api/v1/leads')
export class LeadsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly leads: LeadsService,
  ) {}

  @Get()
  @Requires('lead.view')
  list(@CurrentStaff() staff: Principal, @Query() query: LeadQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leads.list(tx, query));
  }

  @Get(':id')
  @Requires('lead.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leads.get(tx, id));
  }

  @Get(':id/activities')
  @Requires('lead.view')
  activities(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leads.activities(tx, id, query));
  }

  @Post()
  @Requires('lead.edit')
  @ApiHeader(KEY)
  create(
    @Body() body: CreateLeadDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.leads.create(tx, staff, body));
  }

  @Patch(':id')
  @Requires('lead.edit')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateLeadDto, @CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leads.update(tx, staff, id, body));
  }

  @Put(':id/assignee')
  @Requires('lead.edit')
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() body: AssignLeadDto, @CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leads.assign(tx, staff, id, body));
  }

  @Put(':id/follow-up')
  @Requires('lead.edit')
  followUp(@Param('id', ParseUUIDPipe) id: string, @Body() body: FollowUpDto, @CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leads.followUp(tx, staff, id, body));
  }

  @Post(':id/activities')
  @Requires('lead.edit')
  @ApiHeader(KEY)
  addActivity(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: LeadActivityDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.leads.addActivity(tx, staff, id, body));
  }

  @Post(':id/convert')
  @HttpCode(200)
  @Requires('lead.convert')
  @ApiHeader(KEY)
  convert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ConvertLeadDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.leads.convert(tx, staff, id, body, meta));
  }
}
