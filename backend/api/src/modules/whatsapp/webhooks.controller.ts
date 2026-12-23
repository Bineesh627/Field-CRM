/** Meta's side of the door. No session and no company in the address: only the signature counts. */
import { Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Logger } from 'pino';
import { Public } from '../../kernel/auth/access.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import { forbidden, invalid, unauthenticated } from '../../kernel/errors.js';
import { LOGGER } from '../../kernel/logger.js';
import { RedisService } from '../../kernel/redis.js';
import type { AppRequest } from '../../kernel/request.js';
import { assertConfigured } from './channels.service.js';
import { EventsService } from './events.service.js';
import { parseWebhook, sameText, signatureMatches } from './webhook.js';

@ApiExcludeController()
@Controller('webhooks/whatsapp')
export class WebhooksController {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly redis: RedisService,
    private readonly events: EventsService,
  ) {}

  /** Meta asks once, when the address is entered in its dashboard. */
  @Get()
  @Public()
  async confirm(@Query() query: Record<string, unknown>, @Req() request: AppRequest, @Res() response: Response): Promise<void> {
    assertConfigured(this.config);
    const token = query['hub.verify_token'];
    const challenge = query['hub.challenge'];
    if (query['hub.mode'] !== 'subscribe' || typeof token !== 'string' || !sameText(token, this.config.WHATSAPP_VERIFY_TOKEN!)) {
      await this.redis.consume(`webhook-refused:${request.ip}`, 30, 60);
      throw forbidden();
    }
    if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(challenge)) throw invalid('No challenge was sent.');
    response.type('text/plain').send(challenge);
  }

  @Post()
  @Public()
  @HttpCode(200)
  async receive(@Req() request: AppRequest): Promise<{ received: true }> {
    assertConfigured(this.config);
    const body: unknown = request.body;
    const signature = request.headers['x-hub-signature-256'];
    if (!Buffer.isBuffer(body) || typeof signature !== 'string' || !signatureMatches(this.config.WHATSAPP_APP_SECRET!, body, signature)) {
      await this.redis.consume(`webhook-refused:${request.ip}`, 30, 60);
      throw unauthenticated();
    }
    let events: ReturnType<typeof parseWebhook> = null;
    try {
      events = parseWebhook(JSON.parse(body.toString('utf8')));
    } catch {
      // Signed but not readable. Refusing it would only make Meta repeat it for days.
    }
    const { unknown } = events?.length ? await this.events.store(events) : { unknown: 0 };
    if (!events || unknown) this.logger.warn({ requestId: request.requestId, readable: events !== null, unknown }, 'whatsapp events left out');
    return { received: true };
  }
}
