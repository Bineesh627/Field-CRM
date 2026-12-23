/**
 * The customer's routes. Every one is marked with a portal action, and every ID in an address is
 * looked up within the session's tenant and customer: a record that belongs to somebody else
 * answers 404, exactly like one that does not exist.
 */
import {
  Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, StreamableFile,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import type { Response } from 'express';
import { Meta } from '../../kernel/auth/access.js';
import { Portal, PortalAction } from '../../kernel/auth/portal-access.js';
import type { PortalPrincipal } from '../../kernel/auth/portal-token.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { PageQuery } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { QuotationsService } from '../billing/quotations.service.js';
import { ExtraWorkService } from '../jobs/extra-work.service.js';
import { CreateTicketDto, CustomerDecisionDto, FeedbackDto, PortalJobQuery } from './dto.js';
import { FeedbackService } from './feedback.service.js';
import { PortalRecordsService } from './portal-records.service.js';
import { TicketsService } from './tickets.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('portal')
@ApiCookieAuth()
@Controller('portal/v1')
export class PortalController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly records: PortalRecordsService,
    private readonly tickets: TicketsService,
    private readonly feedback: FeedbackService,
    private readonly extra: ExtraWorkService,
    private readonly quotes: QuotationsService,
  ) {}

  @Get('jobs')
  @PortalAction('job.view')
  jobs(@Portal() who: PortalPrincipal, @Query() query: PortalJobQuery) {
    return this.read(who, (tx) => this.records.jobs(tx, who, query));
  }

  @Get('jobs/:id')
  @PortalAction('job.view')
  job(@Portal() who: PortalPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.read(who, (tx) => this.records.job(tx, who, id));
  }

  @Get('jobs/:id/report')
  @PortalAction('job_report.view')
  report(@Portal() who: PortalPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.read(who, (tx) => this.records.report(tx, who, id));
  }

  @Get('jobs/:id/files/:fileId')
  @PortalAction('job_report.view')
  async file(
    @Portal() who: PortalPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
  ) {
    const file = await this.records.file(who, id, fileId);
    return new StreamableFile(file.body, {
      type: file.type,
      // Nothing a customer opens here is ever run as a page.
      disposition: `${file.type === 'application/pdf' ? 'attachment' : 'inline'}; filename="${file.id}"`,
      length: file.body.length,
    });
  }

  @Post('jobs/:id/feedback')
  @PortalAction('feedback.create')
  @ApiHeader(KEY)
  giveFeedback(
    @Portal() who: PortalPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: FeedbackDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    return this.write(who, request, response, 201, (tx) => this.feedback.give(tx, who, id, body, meta));
  }

  @Get('extra-work')
  @PortalAction('extra_work.view')
  extraWork(@Portal() who: PortalPrincipal) {
    return this.read(who, (tx) => this.records.extraWork(tx, who));
  }

  @Post('extra-work/:id/approve')
  @PortalAction('extra_work.decide')
  @HttpCode(200)
  @ApiHeader(KEY)
  approve(
    @Portal() who: PortalPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CustomerDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    return this.write(who, request, response, 200, (tx) =>
      this.extra.decideAsCustomer(tx, who, id, 'approved', body, meta));
  }

  @Post('extra-work/:id/reject')
  @PortalAction('extra_work.decide')
  @HttpCode(200)
  @ApiHeader(KEY)
  reject(
    @Portal() who: PortalPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CustomerDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    return this.write(who, request, response, 200, (tx) =>
      this.extra.decideAsCustomer(tx, who, id, 'rejected', body, meta));
  }

  @Get('invoices')
  @PortalAction('invoice.view')
  invoices(@Portal() who: PortalPrincipal, @Query() query: PageQuery) {
    return this.read(who, (tx) => this.records.invoices(tx, who, query));
  }

  @Get('invoices/:id')
  @PortalAction('invoice.view')
  invoice(@Portal() who: PortalPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.read(who, (tx) => this.records.invoice(tx, who, id));
  }

  @Get('quotations')
  @PortalAction('quotation.view')
  quotations(@Portal() who: PortalPrincipal, @Query() query: PageQuery) {
    return this.read(who, (tx) => this.records.quotations(tx, who, query));
  }

  @Get('quotations/:id')
  @PortalAction('quotation.view')
  quotation(@Portal() who: PortalPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.read(who, (tx) => this.records.quotation(tx, who, id));
  }

  @Post('quotations/:id/approve')
  @PortalAction('quotation.decide')
  @HttpCode(200)
  @ApiHeader(KEY)
  approveQuotation(
    @Portal() who: PortalPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CustomerDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    return this.write(who, request, response, 200, async (tx) => {
      await this.quotes.decideAsCustomer(tx, who, id, 'approved', body, meta);
      return this.records.quotation(tx, who, id);
    });
  }

  @Post('quotations/:id/reject')
  @PortalAction('quotation.decide')
  @HttpCode(200)
  @ApiHeader(KEY)
  rejectQuotation(
    @Portal() who: PortalPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CustomerDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    return this.write(who, request, response, 200, async (tx) => {
      await this.quotes.decideAsCustomer(tx, who, id, 'rejected', body, meta);
      return this.records.quotation(tx, who, id);
    });
  }

  @Get('contracts')
  @PortalAction('contract.view')
  contracts(@Portal() who: PortalPrincipal) {
    return this.read(who, (tx) => this.records.contracts(tx, who));
  }

  @Get('assets')
  @PortalAction('asset.view')
  assets(@Portal() who: PortalPrincipal) {
    return this.read(who, (tx) => this.records.assets(tx, who));
  }

  @Get('requests')
  @PortalAction('ticket.view')
  requests(@Portal() who: PortalPrincipal, @Query() query: PageQuery) {
    return this.read(who, (tx) => this.tickets.mine(tx, who, query));
  }

  @Post('requests')
  @PortalAction('ticket.create')
  @ApiHeader(KEY)
  createRequest(
    @Portal() who: PortalPrincipal,
    @Body() body: CreateTicketDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @Meta() meta: RequestMeta,
  ) {
    return this.write(who, request, response, 201, (tx) => this.tickets.create(tx, who, body, meta));
  }

  private read<T>(who: PortalPrincipal, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.withCustomer(who.tenantId, who.customerId, work);
  }

  /** A write is safe to send again: the same key returns the first answer. */
  private async write<T>(
    who: PortalPrincipal, request: AppRequest, response: Response, status: number,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const key = request.headers[IDEMPOTENCY_HEADER];
    const result = await this.idempotency.run(
      {
        tenantId: who.tenantId,
        principalId: who.customerId,
        principalType: 'customer',
        key: typeof key === 'string' ? key : undefined,
        method: request.method,
        path: request.path,
        body: request.body,
      },
      async (tx) => ({ status, body: await work(tx) }),
    );
    if (result.replayed) response.setHeader('Idempotent-Replay', 'true');
    response.status(result.status);
    return result.body;
  }
}
