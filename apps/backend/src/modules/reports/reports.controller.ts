import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { PageQuery } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { CreateExportDto, PeriodQuery, PersonalQuery } from './dto.js';
import { ExportsService } from './exports.service.js';
import { ReportsService } from './reports.service.js';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('api/v1')
export class ReportsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly reports: ReportsService,
    private readonly exports: ExportsService,
  ) {}

  @Get('reports/operations')
  @Requires('report.view.operations')
  operations(@CurrentStaff() staff: Principal, @Query() query: PeriodQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reports.operations(tx, staff, query));
  }

  @Get('reports/personal')
  @Requires('report.view.personal')
  personal(@CurrentStaff() staff: Principal, @Query() query: PersonalQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reports.personal(tx, staff, query, query.userId));
  }

  @Get('reports/sales')
  @Requires('report.view.sales')
  sales(@CurrentStaff() staff: Principal, @Query() query: PeriodQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reports.sales(tx, staff, query));
  }

  @Get('reports/finance')
  @Requires('report.view.finance')
  finance(@CurrentStaff() staff: Principal, @Query() query: PeriodQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reports.finance(tx, staff, query));
  }

  @Get('reports/stock')
  @Requires('report.view.stock')
  stock(@CurrentStaff() staff: Principal, @Query() query: PeriodQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reports.stock(tx, staff, query));
  }

  @Get('exports')
  @Requires('report.export')
  list(@CurrentStaff() staff: Principal, @Query() query: PageQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.exports.list(tx, query));
  }

  @Post('exports')
  @Requires('report.export')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  request(
    @Body() body: CreateExportDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 202, (tx) => this.exports.request(tx, staff, body, meta));
  }

  @Get('exports/:id/file')
  @Requires('report.export')
  async file(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    const { name, content } = await this.db.withTenant(staff.tenantId, (tx) => this.exports.download(tx, staff, id, meta));
    return new StreamableFile(Buffer.from(content, 'utf8'), {
      type: 'text/csv; charset=utf-8', disposition: `attachment; filename="${name}"`,
    });
  }
}
