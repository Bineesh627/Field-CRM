import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Matches, Max, Min } from 'class-validator';
import { CurrentTenant, Requires } from '../../kernel/auth/access.js';
import { Text, Uuid } from '../../kernel/dto.js';
import { Database } from '../../kernel/database/database.js';
import type { ResolvedTenant } from '../../kernel/request.js';
import { AuditService } from './audit.service.js';

export class AuditQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\d{1,18}$/)
  cursor?: string;

  @Text(60, { optional: true }) entity?: string;
  /** The start of the action, such as `job.`. */
  @Text(100, { optional: true }) action?: string;
  @Uuid({ optional: true }) userId?: string;
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller('api/v1/audit-log')
export class AuditController {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @Requires('audit.view')
  list(@CurrentTenant() tenant: ResolvedTenant, @Query() query: AuditQueryDto) {
    return this.db.withTenant(tenant.id, (tx) =>
      this.audit.list(tx, query.limit ?? 25, query.cursor, query),
    );
  }
}
