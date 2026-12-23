import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import { ALLOWED_UPLOAD_TYPES } from '@core-field/validation';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import {
  DecideExtraWorkDto, ExtraWorkDto, ReadingDto, RegisterAttachmentDto, SaveFormResponseDto, SurveyDto,
} from './dto.js';
import { ExecutionService } from './execution.service.js';
import { ExtraWorkService } from './extra-work.service.js';
import { FieldRecordsService } from './field-records.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

/** What happens on site: form answers, files and extra work. */
@ApiTags('execution')
@ApiBearerAuth()
@Controller('api/v1')
export class ExecutionController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly execution: ExecutionService,
    private readonly extraWork: ExtraWorkService,
    private readonly records: FieldRecordsService,
  ) {}

  @Get('jobs/:id/form-response')
  @Requires('execution.view')
  formResponse(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.execution.formResponse(tx, staff, id));
  }

  @Put('jobs/:id/form-response')
  @Requires('execution.edit')
  @ApiHeader(KEY)
  saveFormResponse(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SaveFormResponseDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) =>
      this.execution.saveFormResponse(tx, staff, id, body),
    );
  }

  @Get('jobs/:id/attachments')
  @Requires('execution.view')
  attachments(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.execution.listAttachments(tx, staff, id));
  }

  @Post('jobs/:id/attachments')
  @Requires('execution.edit')
  @ApiHeader(KEY)
  register(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RegisterAttachmentDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.execution.register(tx, staff, id, body));
  }

  /** Safe to repeat: the same bytes for the same attachment have one effect. */
  @Put('attachments/:id/content')
  @Requires('execution.edit')
  @ApiConsumes(...ALLOWED_UPLOAD_TYPES)
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  upload(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Req() request: AppRequest) {
    return this.execution.upload(staff, id, request.body, request.headers['content-type']);
  }

  @Get('attachments/:id/content')
  @Requires('execution.view')
  async download(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    const file = await this.execution.download(staff, id);
    return new StreamableFile(file.body, {
      type: file.type,
      disposition: `attachment; filename="${file.id}.${file.type.split('/')[1]}"`,
    });
  }

  @Get('jobs/:id/readings')
  @Requires('execution.view')
  readings(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.records.listReadings(tx, staff, id));
  }

  @Post('jobs/:id/readings')
  @Requires('execution.edit')
  @ApiHeader(KEY)
  addReading(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReadingDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.records.addReading(tx, staff, id, body));
  }

  @Get('jobs/:id/survey')
  @Requires('execution.view')
  survey(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.records.survey(tx, staff, id));
  }

  @Post('jobs/:id/survey')
  @Requires('execution.edit')
  @ApiHeader(KEY)
  addSurvey(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SurveyDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.records.addSurvey(tx, staff, id, body));
  }

  @Get('jobs/:id/extra-work')
  @Requires('extra_work.view')
  listExtraWork(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.extraWork.list(tx, staff, id));
  }

  @Post('jobs/:id/extra-work')
  @Requires('extra_work.request')
  @ApiHeader(KEY)
  requestExtraWork(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ExtraWorkDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.extraWork.request(tx, staff, id, body));
  }

  @Post('extra-work/:id/approve')
  @HttpCode(200)
  @Requires('extra_work.approve')
  @ApiHeader(KEY)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideExtraWorkDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) =>
      this.extraWork.decide(tx, staff, id, 'approved', body, meta),
    );
  }

  @Post('extra-work/:id/reject')
  @HttpCode(200)
  @Requires('extra_work.approve')
  @ApiHeader(KEY)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideExtraWorkDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) =>
      this.extraWork.decide(tx, staff, id, 'rejected', body, meta),
    );
  }
}
