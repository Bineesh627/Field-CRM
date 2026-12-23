import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Authenticated, CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { AcceptDto, AiRequestDto, AiSettingsDto, RejectDto, RunQuery, SuggestionQuery } from './dto.js';
import { SuggestionsService } from './suggestions.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

/**
 * Which kinds a person may see and accept depends on the kind, so the service decides (kinds.ts).
 * A role without any of the AI permissions is refused by every route here but the settings.
 */
@ApiTags('ai')
@ApiBearerAuth()
@Controller('api/v1/ai')
export class AiController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly suggestions: SuggestionsService,
  ) {}

  @Get('settings')
  @Authenticated()
  settings(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.suggestions.settings(tx, staff.tenantId));
  }

  @Put('settings')
  @Requires('settings.manage')
  configure(@CurrentStaff() staff: Principal, @Body() body: AiSettingsDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.suggestions.configure(tx, staff, body, meta));
  }

  @Post('requests')
  @Authenticated()
  @ApiHeader(KEY)
  request(
    @Body() body: AiRequestDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 202, (tx) => this.suggestions.request(tx, staff, body, meta));
  }

  @Get('requests')
  @Authenticated()
  runs(@CurrentStaff() staff: Principal, @Query() query: RunQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.suggestions.runs(tx, staff, query));
  }

  @Get('suggestions')
  @Authenticated()
  list(@CurrentStaff() staff: Principal, @Query() query: SuggestionQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.suggestions.list(tx, staff, query));
  }

  @Post('suggestions/:id/accept')
  @Authenticated()
  @ApiHeader(KEY)
  accept(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: AcceptDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.suggestions.settle(staff, id, meta, () =>
      this.idempotency.respond(request, response, 200, (tx) => this.suggestions.accept(tx, staff, id, body, meta)));
  }

  @Post('suggestions/:id/reject')
  @Authenticated()
  @ApiHeader(KEY)
  reject(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: RejectDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.suggestions.reject(tx, staff, id, body, meta));
  }
}
