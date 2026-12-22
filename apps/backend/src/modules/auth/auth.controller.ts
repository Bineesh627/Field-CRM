import { Body, Controller, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Authenticated, CurrentStaff, CurrentTenant, Meta, Public } from '../../kernel/auth/access.js';
import type { Cookies } from '../../kernel/auth/devices.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import type { AppRequest, RequestMeta, ResolvedTenant } from '../../kernel/request.js';
import { AuthService, type IssuedSession } from './auth.service.js';
import { CsrfGuard } from './csrf.guard.js';
import { EmailDto, LoginDto, SetPasswordDto } from './dto.js';

export const REFRESH_COOKIE = 'cf_refresh';

@ApiTags('auth')
@Controller('api/v1/auth')
export class AuthController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly auth: AuthService,
  ) {}

  @Post('login')
  @Public()
  @UseGuards(CsrfGuard)
  @HttpCode(200)
  async login(
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: LoginDto,
    @Req() request: AppRequest,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    return this.send(response, await this.auth.login(tenant, body.email, body.password, meta, request.cookies as Cookies));
  }

  @Post('refresh')
  @Public()
  @UseGuards(CsrfGuard)
  @HttpCode(200)
  async refresh(
    @CurrentTenant() tenant: ResolvedTenant,
    @Req() request: AppRequest,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    const cookies = request.cookies as Cookies;
    return this.send(response, await this.auth.refresh(tenant, cookies?.[REFRESH_COOKIE], meta, cookies));
  }

  @Post('logout')
  @Authenticated()
  @ApiBearerAuth()
  @UseGuards(CsrfGuard)
  @HttpCode(204)
  async logout(
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.auth.logout(staff, meta);
    response.clearCookie(REFRESH_COOKIE, this.cookieOptions());
  }

  @Post('password/forgot')
  @Public()
  @HttpCode(202)
  async forgot(
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: EmailDto,
    @Meta() meta: RequestMeta,
  ) {
    await this.auth.forgotPassword(tenant, body.email, meta);
    return { message: 'If that account exists, an email is on its way.' };
  }

  @Post('password/reset')
  @Public()
  @HttpCode(204)
  reset(
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: SetPasswordDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.auth.setPassword(tenant, 'password_reset', body.token, body.password, meta);
  }

  @Post('invitation/accept')
  @Public()
  @HttpCode(204)
  accept(
    @CurrentTenant() tenant: ResolvedTenant,
    @Body() body: SetPasswordDto,
    @Meta() meta: RequestMeta,
  ) {
    return this.auth.setPassword(tenant, 'invitation', body.token, body.password, meta);
  }

  private cookieOptions() {
    // No Domain attribute: the cookie stays on the one tenant subdomain that set it.
    return {
      httpOnly: true,
      secure: this.config.COOKIE_SECURE,
      sameSite: 'strict' as const,
      path: '/api/v1/auth',
    };
  }

  private send(response: Response, session: IssuedSession) {
    response.cookie(REFRESH_COOKIE, session.refreshToken, {
      ...this.cookieOptions(),
      expires: session.refreshExpiresAt,
    });
    return { accessToken: session.accessToken, expiresIn: session.expiresIn };
  }
}
