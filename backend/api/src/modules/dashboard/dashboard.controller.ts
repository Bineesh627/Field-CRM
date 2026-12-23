import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Authenticated, CurrentStaff } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { DashboardService } from './dashboard.service.js';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('api/v1/dashboard')
export class DashboardController {
  constructor(
    private readonly db: Database,
    private readonly dashboard: DashboardService,
  ) {}

  /** Any signed-in user may ask; each section is checked against their own permissions. */
  @Get()
  @Authenticated()
  summary(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.dashboard.summary(tx, staff));
  }
}
