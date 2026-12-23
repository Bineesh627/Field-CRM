import { Controller, Get, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { limitedTo } from '../../kernel/auth/scope.js';
import { Database } from '../../kernel/database/database.js';
import { forbidden } from '../../kernel/errors.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { ImportsService } from './imports.service.js';

const KEY = { name: 'Idempotency-Key', required: true };
const CSV = { schema: { type: 'string', example: 'name,phone,email\nAisha,+971501234567,aisha@example.com' } };

/** Each kind of record is imported with the permission that edits it. */
@ApiTags('imports')
@ApiBearerAuth()
@Controller('api/v1/imports')
export class ImportsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly imports: ImportsService,
  ) {}

  @Post('customers')
  @Requires('customer.edit')
  @ApiHeader(KEY)
  @ApiConsumes('text/csv')
  @ApiBody(CSV)
  customers(
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    const csv = this.imports.requireCsv(request.body);
    return this.idempotency.respond(request, response, 202, async (tx) => {
      // An assigned-scope editor cannot add customers in bulk.
      if (limitedTo(staff, 'customer.edit')) throw forbidden();
      return this.imports.queue(tx, staff, 'customers', csv, meta);
    });
  }

  @Post('leads')
  @Requires('lead.edit')
  @ApiHeader(KEY)
  @ApiConsumes('text/csv')
  @ApiBody(CSV)
  leads(
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    const csv = this.imports.requireCsv(request.body);
    return this.idempotency.respond(request, response, 202, (tx) =>
      this.imports.queue(tx, staff, 'leads', csv, meta),
    );
  }

  @Get('customers/:id')
  @Requires('customer.edit')
  customerImport(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.imports.get(tx, 'customers', id));
  }

  @Get('leads/:id')
  @Requires('lead.edit')
  leadImport(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.imports.get(tx, 'leads', id));
  }
}
