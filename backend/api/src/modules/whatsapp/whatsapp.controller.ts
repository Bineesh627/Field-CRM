import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { PageQuery, VersionDto } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { ChannelsService } from './channels.service.js';
import { ConsentsService } from './consents.service.js';
import {
  ConsentQuery, ConversationQuery, CreateChannelDto, LinkContactDto, MessageQuery, RecordConsentDto, SendMessageDto, UpdateChannelDto,
} from './dto.js';
import { EventsService } from './events.service.js';
import { MessagesService } from './messages.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('whatsapp')
@ApiBearerAuth()
@Controller('api/v1/whatsapp')
export class WhatsAppController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly channels: ChannelsService,
    private readonly events: EventsService,
    private readonly consents: ConsentsService,
  ) {}

  @Get('channels')
  @Requires('settings.manage')
  setup(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.channels.setup(tx));
  }

  @Post('channels')
  @Requires('settings.manage')
  create(@CurrentStaff() staff: Principal, @Body() body: CreateChannelDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.channels.create(tx, staff, body, meta));
  }

  @Patch('channels/:id')
  @Requires('settings.manage')
  update(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateChannelDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.channels.update(tx, staff, id, body, meta));
  }

  @Post('channels/:id/verify')
  @Requires('settings.manage')
  @HttpCode(200)
  verify(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Meta() meta: RequestMeta) {
    return this.channels.verify(staff, id, body.version, meta);
  }

  @Post('channels/:id/disable')
  @Requires('settings.manage')
  @HttpCode(200)
  disable(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.channels.disable(tx, staff, id, body.version, meta));
  }

  @Post('channels/:id/templates/sync')
  @Requires('settings.manage')
  @HttpCode(200)
  sync(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Meta() meta: RequestMeta) {
    return this.channels.sync(staff, id, meta);
  }

  @Get('templates')
  @Requires('message.view')
  templates(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.channels.templates(tx));
  }

  /** Of one conversation or customer: what they agree to now, and how that came about. */
  @Get('consents')
  @Requires('message.view')
  consentsOf(@CurrentStaff() staff: Principal, @Query() query: ConsentQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.consents.view(tx, staff, query));
  }

  @Post('consents')
  @Requires('message.send')
  @ApiHeader(KEY)
  recordConsent(
    @Body() body: RecordConsentDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.consents.record(tx, staff, body, meta));
  }

  /** What could not be processed and was put aside. */
  @Get('events')
  @Requires('settings.manage')
  dead(@CurrentStaff() staff: Principal, @Query() query: PageQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.events.list(tx, query));
  }

  @Post('events/:id/retry')
  @Requires('settings.manage')
  @ApiHeader(KEY)
  retryEvent(
    @Param('id', ParseUUIDPipe) id: string, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.events.retry(tx, staff, id, meta));
  }
}

@ApiTags('messages')
@ApiBearerAuth()
@Controller('api/v1')
export class MessagesController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly messages: MessagesService,
  ) {}

  @Get('conversations')
  @Requires('message.view')
  conversations(@CurrentStaff() staff: Principal, @Query() query: ConversationQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.messages.conversations(tx, query));
  }

  @Get('conversations/:id')
  @Requires('message.view')
  conversation(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.messages.conversation(tx, id));
  }

  @Put('conversations/:id/customer')
  @Requires('message.send')
  link(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: LinkContactDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.messages.link(tx, staff, id, body.customerId, meta));
  }

  @Post('conversations/:id/done')
  @Requires('message.send')
  @HttpCode(200)
  release(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.messages.release(tx, id));
  }

  @Get('messages')
  @Requires('message.view')
  list(@CurrentStaff() staff: Principal, @Query() query: MessageQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.messages.list(tx, query));
  }

  @Post('messages')
  @Requires('message.send')
  @ApiHeader(KEY)
  send(
    @Body() body: SendMessageDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.messages.send(tx, staff, body, meta));
  }

  @Post('messages/:id/retry')
  @Requires('message.send')
  @ApiHeader(KEY)
  retry(
    @Param('id', ParseUUIDPipe) id: string, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.messages.retry(tx, staff, id, meta));
  }
}
