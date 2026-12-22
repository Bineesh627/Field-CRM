import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { RequestMeta } from '../../kernel/request.js';
import { CreateUserDto, SetRolesDto, UpdateUserDto } from './dto.js';
import { UsersService } from './users.service.js';

@ApiTags('users')
@ApiBearerAuth()
@Controller('api/v1/users')
export class UsersController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly users: UsersService,
  ) {}

  @Get()
  @Requires('user.view')
  list(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.users.list(tx));
  }

  @Get(':id')
  @Requires('user.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.users.get(tx, id));
  }

  @Post()
  @Requires('user.manage')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async create(
    @CurrentStaff() staff: Principal,
    @Body() body: CreateUserDto,
    @Headers(IDEMPOTENCY_HEADER) key: string | undefined,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.idempotency.run(
      {
        tenantId: staff.tenantId,
        principalId: staff.userId,
        key,
        method: 'POST',
        path: '/api/v1/users',
        body,
      },
      async (tx) => ({ status: 201, body: await this.users.invite(tx, staff, body, meta) }),
    );
    if (result.replayed) response.setHeader('Idempotent-Replay', 'true');
    response.status(result.status);
    return result.body;
  }

  @Patch(':id')
  @Requires('user.manage')
  update(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateUserDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.users.update(tx, staff, id, body, meta));
  }

  @Put(':id/roles')
  @Requires('user.manage')
  setRoles(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetRolesDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.users.setRoles(tx, staff, id, body.roles, meta),
    );
  }

  @Post(':id/deactivate')
  @Requires('user.manage')
  @HttpCode(200)
  deactivate(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.users.setActive(tx, staff, id, false, meta),
    );
  }

  @Post(':id/activate')
  @Requires('user.manage')
  @HttpCode(200)
  activate(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) =>
      this.users.setActive(tx, staff, id, true, meta),
    );
  }
}
