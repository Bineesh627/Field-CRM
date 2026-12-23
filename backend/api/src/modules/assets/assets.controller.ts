import {
  Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { VersionDto } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { AssetsService } from './assets.service.js';
import { AssetQuery, CreateAssetDto, UpdateAssetDto } from './dto.js';

@ApiTags('assets')
@ApiBearerAuth()
@Controller('api/v1/assets')
export class AssetsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly assets: AssetsService,
  ) {}

  @Get()
  @Requires('asset.view')
  list(@CurrentStaff() staff: Principal, @Query() query: AssetQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.assets.list(tx, staff, query));
  }

  @Get(':id')
  @Requires('asset.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.assets.get(tx, staff, id));
  }

  @Post()
  @Requires('asset.edit')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  create(
    @Body() body: CreateAssetDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.assets.create(tx, staff, body, meta),
    );
  }

  @Patch(':id')
  @Requires('asset.edit')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAssetDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.assets.update(tx, staff, id, body, meta));
  }

  @Post(':id/archive')
  @HttpCode(200)
  @Requires('asset.archive')
  archive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.assets.setArchived(tx, staff, id, body.version, true, meta),
    );
  }

  @Post(':id/restore')
  @HttpCode(200)
  @Requires('asset.archive')
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.assets.setArchived(tx, staff, id, body.version, false, meta),
    );
  }
}
