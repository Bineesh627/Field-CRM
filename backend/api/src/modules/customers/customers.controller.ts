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
import { CustomersService } from './customers.service.js';
import {
  CreateContactDto, CreateCustomerDto, CreateLocationDto, CustomerQuery, UpdateContactDto,
  UpdateCustomerDto, UpdateLocationDto,
} from './dto.js';

@ApiTags('customers')
@ApiBearerAuth()
@Controller('api/v1/customers')
export class CustomersController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly customers: CustomersService,
  ) {}

  @Get()
  @Requires('customer.view')
  list(@CurrentStaff() staff: Principal, @Query() query: CustomerQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.customers.list(tx, staff, query));
  }

  @Get(':id')
  @Requires('customer.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.customers.get(tx, staff, id));
  }

  @Post()
  @Requires('customer.edit')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  create(
    @Body() body: CreateCustomerDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.customers.create(tx, staff, body, meta),
    );
  }

  @Patch(':id')
  @Requires('customer.edit')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCustomerDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.customers.update(tx, staff, id, body, meta));
  }

  @Post(':id/archive')
  @HttpCode(200)
  @Requires('customer.archive')
  archive(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.customers.setArchived(tx, staff, id, body.version, true, meta),
    );
  }

  @Post(':id/restore')
  @HttpCode(200)
  @Requires('customer.archive')
  restore(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VersionDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.customers.setArchived(tx, staff, id, body.version, false, meta),
    );
  }

  @Post(':id/contacts')
  @Requires('customer.edit')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  addContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateContactDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.customers.addContact(tx, staff, id, body, meta),
    );
  }

  @Patch(':id/contacts/:contactId')
  @Requires('customer.edit')
  updateContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() body: UpdateContactDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.customers.updateContact(tx, staff, id, contactId, body, meta),
    );
  }

  @Post(':id/locations')
  @Requires('customer.edit')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  addLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreateLocationDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) =>
      this.customers.addLocation(tx, staff, id, body, meta),
    );
  }

  @Patch(':id/locations/:locationId')
  @Requires('customer.edit')
  updateLocation(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('locationId', ParseUUIDPipe) locationId: string,
    @Body() body: UpdateLocationDto,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.customers.updateLocation(tx, staff, id, locationId, body, meta),
    );
  }
}
