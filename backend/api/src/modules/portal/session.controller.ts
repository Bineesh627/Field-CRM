import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentTenant, Meta } from '../../kernel/auth/access.js';
import { Portal, PortalAction, PortalPublic } from '../../kernel/auth/portal-access.js';
import { PORTAL_COOKIE, type PortalPrincipal } from '../../kernel/auth/portal-token.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import { Database } from '../../kernel/database/database.js';
import type { RequestMeta, ResolvedTenant } from '../../kernel/request.js';
import { ExchangeDto } from './dto.js';
import { PortalSessionService } from './portal-session.service.js';

@ApiTags('portal')
@Controller('portal/v1/session')
export class PortalSessionController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: Database,
    private readonly sessions: PortalSessionService,
  ) {}

  /** The token comes in the body, never in the address, so it stays out of logs. */
  @Post()
  @PortalPublic()
  @HttpCode(200)
  async exchange(
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: ExchangeDto,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    const session = await this.sessions.exchange(tenant, body.token, meta);
    response.cookie(PORTAL_COOKIE, session.token, { ...this.cookieOptions(), expires: session.expiresAt });
    return { expiresAt: session.expiresAt.toISOString() };
  }

  @Get()
  @ApiCookieAuth()
  @PortalAction('session.view')
  me(@Portal() who: PortalPrincipal) {
    return this.db.withCustomer(who.tenantId, who.customerId, (tx) => this.sessions.me(tx, who));
  }

  @Delete()
  @ApiCookieAuth()
  @PortalAction('session.end')
  @HttpCode(204)
  async end(
    @Portal() who: PortalPrincipal,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.db.withCustomer(who.tenantId, who.customerId, (tx) => this.sessions.end(tx, who, meta));
    response.clearCookie(PORTAL_COOKIE, this.cookieOptions());
  }

  private cookieOptions() {
    // Host-only, and sent to the portal's API alone. No script can read it.
    return {
      httpOnly: true,
      secure: this.config.COOKIE_SECURE,
      sameSite: 'strict' as const,
      path: '/portal/v1',
    };
  }
}
