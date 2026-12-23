import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { ContractsService } from './contracts.service.js';
import { CancelContractDto, ContractQuery, CreateContractDto, UpdateContractDto } from './dto.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('contracts')
@ApiBearerAuth()
@Controller('api/v1/contracts')
export class ContractsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly contracts: ContractsService,
  ) {}

  @Get()
  @Requires('contract.view')
  list(@CurrentStaff() staff: Principal, @Query() query: ContractQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.contracts.list(tx, query));
  }

  @Get(':id')
  @Requires('contract.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.contracts.get(tx, id));
  }

  @Post()
  @Requires('contract.edit')
  @ApiHeader(KEY)
  create(
    @Body() body: CreateContractDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.contracts.create(tx, staff, body, meta));
  }

  @Patch(':id')
  @Requires('contract.edit')
  update(
    @CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateContractDto, @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.contracts.update(tx, staff, id, body, meta));
  }

  @Post(':id/cancel')
  @Requires('contract.edit')
  @ApiHeader(KEY)
  cancel(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: CancelContractDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.contracts.cancel(tx, staff, id, body, meta));
  }
}
