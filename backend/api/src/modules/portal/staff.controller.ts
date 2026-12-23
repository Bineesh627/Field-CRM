/** What staff do about the portal. These are ordinary staff routes under the staff guard. */
import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CurrentStaff, CurrentTenant, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import type { RequestMeta, ResolvedTenant } from '../../kernel/request.js';
import { CreatePortalLinkDto, TicketQuery, UpdateTicketDto } from './dto.js';
import { FeedbackService } from './feedback.service.js';
import { PortalLinksService } from './portal-links.service.js';
import { TicketsService } from './tickets.service.js';

@ApiTags('portal administration')
@ApiBearerAuth()
@Controller('api/v1')
export class PortalStaffController {
  constructor(
    private readonly db: Database,
    private readonly links: PortalLinksService,
    private readonly tickets: TicketsService,
    private readonly feedback: FeedbackService,
  ) {}

  @Get('customers/:id/portal-links')
  @Requires('portal.manage')
  list(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.links.list(tx, staff, id));
  }

  /**
   * No idempotency key: replaying would mean keeping the link's token. A repeated click makes a
   * second link, which can be revoked.
   */
  @Post('customers/:id/portal-links')
  @Requires('portal.manage')
  issue(
    @CurrentStaff() staff: Principal,
    @CurrentTenant() tenant: ResolvedTenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CreatePortalLinkDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.links.issue(tx, staff, tenant, id, body, meta));
  }

  @Post('portal-links/:id/revoke')
  @Requires('portal.manage')
  @HttpCode(200)
  revoke(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.links.revoke(tx, staff, id, meta));
  }

  /** Those who can raise a job can act on a request for one. */
  @Get('service-requests')
  @Requires('job.create')
  requests(@CurrentStaff() staff: Principal, @Query() query: TicketQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.tickets.list(tx, staff, query));
  }

  @Patch('service-requests/:id')
  @Requires('job.create')
  updateRequest(
    @CurrentStaff() staff: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateTicketDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.tickets.update(tx, staff, id, body, meta));
  }

  @Get('jobs/:id/feedback')
  @Requires('execution.view')
  jobFeedback(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.feedback.forStaff(tx, staff, id));
  }
}
