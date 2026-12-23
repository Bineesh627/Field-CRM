import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Me } from '@core-field/shared-types';
import { Authenticated, CurrentStaff } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { roleLabels } from '../users/role-labels.js';

@ApiTags('auth')
@ApiBearerAuth()
@Controller('api/v1/me')
export class MeController {
  constructor(private readonly db: Database) {}

  @Get()
  @Authenticated()
  me(@CurrentStaff() staff: Principal): Promise<Me> {
    return this.db.withTenant(staff.tenantId, async (tx) => {
      const tenant = await tx
        .selectFrom('tenants')
        .select(['id', 'slug', 'name', 'timezone', 'locale', 'currency', 'currency_decimals'])
        .where('id', '=', staff.tenantId)
        .executeTakeFirstOrThrow();
      const labels = await roleLabels(tx);
      return {
        user: { id: staff.userId, name: staff.name, email: staff.email },
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          timezone: tenant.timezone,
          locale: tenant.locale,
          currency: tenant.currency,
          currencyDecimals: tenant.currency_decimals,
        },
        roles: staff.roles,
        permissions: staff.permissions,
        roleLabels: Object.fromEntries(labels.map((l) => [l.role, l.label])) as Me['roleLabels'],
      };
    });
  }
}
