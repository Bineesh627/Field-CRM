import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { SetRoleLabelDto } from './dto.js';
import { roleLabels } from './role-labels.js';

@ApiTags('users')
@ApiBearerAuth()
@Controller('api/v1/role-labels')
export class RoleLabelsController {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Requires('role_label.manage')
  list(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => roleLabels(tx));
  }

  @Put()
  @Requires('role_label.manage')
  set(
    @CurrentStaff() staff: Principal,
    @Body() body: SetRoleLabelDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, async (tx) => {
      const label = body.label?.trim() ?? null;
      if (label === null) {
        await tx
          .deleteFrom('tenant_role_labels')
          .where('role', '=', body.role)
          .where('locale', '=', 'en')
          .execute();
      } else {
        await tx
          .insertInto('tenant_role_labels')
          .values({ tenant_id: staff.tenantId, role: body.role, locale: 'en', label })
          .onConflict((oc) => oc.columns(['tenant_id', 'role', 'locale']).doUpdateSet({ label }))
          .execute();
      }
      await this.audit.record(
        tx,
        staff.tenantId,
        {
          actor: { type: 'user', userId: staff.userId },
          action: 'role_label.changed',
          entity: 'role_label',
          changes: { role: body.role, label },
        },
        meta,
      );
      return roleLabels(tx);
    });
  }
}
