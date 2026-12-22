/** A customer's own choice about WhatsApp. Whose it is comes from the session and never from the body. */
import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { PortalWhatsAppConsent } from '@core-field/shared-types';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import type { Response } from 'express';
import { Meta } from '../../kernel/auth/access.js';
import { Portal, PortalAction } from '../../kernel/auth/portal-access.js';
import type { PortalPrincipal } from '../../kernel/auth/portal-token.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import { RedisService } from '../../kernel/redis.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { ConsentsService } from './consents.service.js';
import { ChooseConsentDto } from './dto.js';

@ApiTags('portal')
@ApiCookieAuth()
@Controller('portal/v1/whatsapp-consent')
export class PortalConsentController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly redis: RedisService,
    private readonly consents: ConsentsService,
  ) {}

  @Get()
  @PortalAction('whatsapp_consent.view')
  mine(@Portal() who: PortalPrincipal): Promise<PortalWhatsAppConsent> {
    return this.db.withCustomer(who.tenantId, who.customerId, (tx) => this.consents.mine(tx, who));
  }

  @Post()
  @PortalAction('whatsapp_consent.decide')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async choose(
    @Portal() who: PortalPrincipal, @Body() body: ChooseConsentDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ): Promise<PortalWhatsAppConsent> {
    // The history keeps every change, so nobody may fill it. Stopping is never held up.
    if (body.agreed) await this.redis.consume(`portal-consent:${who.tenantId}:${who.customerId}`, 20, 3600);
    const key = request.headers[IDEMPOTENCY_HEADER];
    const result = await this.idempotency.run({
      tenantId: who.tenantId, principalId: who.customerId, principalType: 'customer', key: typeof key === 'string' ? key : undefined,
      method: request.method, path: request.path, body: request.body,
    }, async (tx) => ({ status: 200, body: await this.consents.choose(tx, who, body, meta) }));
    if (result.replayed) response.setHeader('Idempotent-Replay', 'true');
    response.status(result.status);
    return result.body;
  }
}
