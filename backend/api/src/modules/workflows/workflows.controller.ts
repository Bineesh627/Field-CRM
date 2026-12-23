import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { CatalogService, INDUSTRY_TEMPLATES } from './catalog.service.js';
import {
  ApplyTemplateDto, CreateFormTemplateDto, CreateJobTypeDto, CreateWorkflowDto, NewFormVersionDto,
  UpdateJobTypeDto, UpdateWorkflowDto,
} from './dto.js';
import { WorkflowsService } from './workflows.service.js';

/** Anyone who sees jobs can read the configuration; only template managers change it. */
@ApiTags('workflows')
@ApiBearerAuth()
@Controller('api/v1')
export class WorkflowsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly workflows: WorkflowsService,
    private readonly catalog: CatalogService,
  ) {}

  @Get('workflows')
  @Requires('job.view')
  list(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.workflows.list(tx));
  }

  @Get('workflows/:id')
  @Requires('job.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.workflows.get(tx, id));
  }

  @Post('workflows')
  @Requires('template.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  create(
    @Body() body: CreateWorkflowDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.workflows.create(tx, staff, body, meta),
    );
  }

  @Put('workflows/:id')
  @Requires('template.manage')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateWorkflowDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.workflows.update(tx, staff, id, body, meta));
  }

  @Get('form-templates')
  @Requires('job.view')
  listForms(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.catalog.listForms(tx));
  }

  @Get('form-templates/:id')
  @Requires('job.view')
  getForm(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.catalog.getForm(tx, id));
  }

  @Post('form-templates')
  @Requires('template.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  createForm(
    @Body() body: CreateFormTemplateDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.catalog.createForm(tx, staff, body, meta),
    );
  }

  @Post('form-templates/:id/versions')
  @Requires('template.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  newFormVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: NewFormVersionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.catalog.newFormVersion(tx, staff, id, body, meta),
    );
  }

  @Get('job-types')
  @Requires('job.view')
  listJobTypes(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.catalog.listJobTypes(tx));
  }

  @Post('job-types')
  @Requires('template.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  createJobType(
    @Body() body: CreateJobTypeDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.catalog.createJobType(tx, staff, body, meta),
    );
  }

  @Patch('job-types/:id')
  @Requires('template.manage')
  updateJobType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateJobTypeDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.catalog.updateJobType(tx, staff, id, body, meta));
  }

  @Get('industry-templates')
  @Requires('template.manage')
  templates() {
    return INDUSTRY_TEMPLATES;
  }

  @Post('industry-templates/apply')
  @HttpCode(200)
  @Requires('template.manage')
  apply(@Body() body: ApplyTemplateDto, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.catalog.applyIndustryTemplate(tx, staff, body.template, meta),
    );
  }
}
