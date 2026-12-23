import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import { ALLOWED_UPLOAD_TYPES } from '@core-field/validation';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { ResolveReviewDto, ReviewQuery, SubmitReviewDto } from './dto.js';
import { ReviewsService } from './reviews.service.js';
import { SnapshotService } from './snapshot.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

/** 409 and not 401: the session is good, the phone only has to register first. */
function requireDevice(staff: Principal): void {
  if (!staff.deviceId) throw new AppError(409, 'DEVICE_NOT_REGISTERED', 'Register this device first.');
}

/** The field app's own routes. Everything else it does uses the ordinary job routes. */
@ApiTags('sync')
@ApiBearerAuth()
@Controller('api/v1/sync')
export class SyncController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly snapshots: SnapshotService,
    private readonly reviews: ReviewsService,
  ) {}

  @Get('bootstrap')
  @Requires('execution.edit')
  bootstrap(@CurrentStaff() staff: Principal) {
    requireDevice(staff);
    return this.db.withTenant(staff.tenantId, (tx) => this.snapshots.build(tx, staff));
  }

  @Post('reviews')
  @Requires('execution.edit')
  @ApiHeader(KEY)
  submit(
    @Body() body: SubmitReviewDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    requireDevice(staff);
    return this.idempotency.respond(request, response, 201, (tx) => this.reviews.submit(tx, staff, body, meta));
  }

  /** Safe to repeat: the same bytes for the same file have one effect. */
  @Put('reviews/:id/files/:fileId')
  @Requires('execution.edit')
  @ApiConsumes(...ALLOWED_UPLOAD_TYPES)
  @ApiBody({ schema: { type: 'string', format: 'binary' } })
  upload(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Req() request: AppRequest,
  ) {
    requireDevice(staff);
    return this.reviews.upload(staff, id, fileId, request.body, request.headers['content-type']);
  }

  @Get('reviews')
  @Requires('sync.review')
  list(@CurrentStaff() staff: Principal, @Query() query: ReviewQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reviews.list(tx, query));
  }

  @Get('reviews/:id')
  @Requires('sync.review')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reviews.get(tx, id));
  }

  @Get('reviews/:id/files/:fileId')
  @Requires('sync.review')
  async file(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    const file = await this.reviews.download(staff, id, fileId);
    return new StreamableFile(file.body, {
      type: file.type,
      disposition: `attachment; filename="${file.id}.${file.type.split('/')[1]}"`,
    });
  }

  @Post('reviews/:id/resolve')
  @HttpCode(200)
  @Requires('sync.review')
  @ApiHeader(KEY)
  resolve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ResolveReviewDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.reviews.resolve(tx, staff, id, body, meta));
  }
}
