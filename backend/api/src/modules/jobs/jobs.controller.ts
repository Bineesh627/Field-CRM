import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { PageQuery } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { AssignmentsService } from './assignments.service.js';
import {
  AssignJobDto, CreateJobDto, JobQuery, RaiseExceptionDto, ReopenJobDto, ResolveExceptionDto,
  TransitionJobDto, UnassignJobDto, UpdateJobDto,
} from './dto.js';
import { JobsService } from './jobs.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('jobs')
@ApiBearerAuth()
@Controller('api/v1/jobs')
export class JobsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly jobs: JobsService,
    private readonly assignments: AssignmentsService,
  ) {}

  @Get()
  @Requires('job.view')
  list(@CurrentStaff() staff: Principal, @Query() query: JobQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.jobs.list(tx, staff, query));
  }

  @Get(':id')
  @Requires('job.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.jobs.get(tx, staff, id));
  }

  @Get(':id/events')
  @Requires('job.view')
  events(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.jobs.events(tx, staff, id, query));
  }

  @Post()
  @Requires('job.create')
  @ApiHeader(KEY)
  create(
    @Body() body: CreateJobDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.jobs.create(tx, staff, body, meta));
  }

  @Patch(':id')
  @Requires('job.edit')
  @ApiHeader(KEY)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateJobDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.jobs.update(tx, staff, id, body));
  }

  @Post(':id/transitions')
  @Requires('job.transition')
  @ApiHeader(KEY)
  transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TransitionJobDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) =>
      this.jobs.transition(tx, staff, id, body, meta),
    );
  }

  @Post(':id/reopen')
  @Requires('job.reopen')
  @ApiHeader(KEY)
  reopen(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReopenJobDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.jobs.reopen(tx, staff, id, body, meta));
  }

  @Post(':id/assign')
  @Requires('job.assign')
  @ApiHeader(KEY)
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignJobDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.assignments.assign(tx, staff, id, body));
  }

  @Post(':id/unassign')
  @Requires('job.assign')
  @ApiHeader(KEY)
  unassign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UnassignJobDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.assignments.unassign(tx, staff, id, body));
  }

  @Post(':id/exceptions')
  @Requires('exception.raise')
  @ApiHeader(KEY)
  raise(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RaiseExceptionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.jobs.raiseException(tx, staff, id, body));
  }

  @Post(':id/exceptions/resolve')
  @Requires('exception.approve')
  @ApiHeader(KEY)
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveExceptionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.jobs.resolveException(tx, staff, id, body));
  }
}
