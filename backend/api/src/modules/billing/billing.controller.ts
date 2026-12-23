import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { VersionDto } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import {
  CreateInvoiceDto, CreateQuotationDto, CreditNoteDto, DecideQuotationDto, InvoiceQuery, QuotationQuery, RecordPaymentDto,
  RefundDto, ReminderRulesDto, UpdateInvoiceDto, UpdateQuotationDto, VoidInvoiceDto, ApproveTaxDto, WithdrawTaxDto,
} from './dto.js';
import { InvoicesService } from './invoices.service.js';
import { QuotationsService } from './quotations.service.js';
import { RemindersService } from './reminders.service.js';
import { SettlementService } from './settlement.service.js';
import { TaxApprovalService } from './tax-approval.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('quotations')
@ApiBearerAuth()
@Controller('api/v1/quotations')
export class QuotationsController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly quotations: QuotationsService,
  ) {}

  @Get()
  @Requires('quotation.view')
  list(@CurrentStaff() staff: Principal, @Query() query: QuotationQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.quotations.list(tx, staff, query));
  }

  @Get(':id')
  @Requires('quotation.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.quotations.get(tx, staff, id));
  }

  @Post()
  @Requires('quotation.draft')
  @ApiHeader(KEY)
  create(
    @Body() body: CreateQuotationDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.quotations.create(tx, staff, body, meta));
  }

  @Patch(':id')
  @Requires('quotation.draft')
  update(
    @CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateQuotationDto, @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.quotations.update(tx, staff, id, body, meta));
  }

  @Post(':id/send')
  @Requires('quotation.edit')
  @ApiHeader(KEY)
  send(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.quotations.send(tx, staff, id, body.version, meta));
  }

  @Post(':id/revise')
  @Requires('quotation.edit')
  @ApiHeader(KEY)
  revise(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.quotations.revise(tx, staff, id, body.version, meta));
  }

  @Post(':id/approve')
  @Requires('quotation.approve')
  @ApiHeader(KEY)
  approve(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: DecideQuotationDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.quotations.decide(tx, staff, id, 'approved', body, meta));
  }

  @Post(':id/reject')
  @Requires('quotation.approve')
  @ApiHeader(KEY)
  reject(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: DecideQuotationDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.quotations.decide(tx, staff, id, 'rejected', body, meta));
  }
}

@ApiTags('invoices')
@ApiBearerAuth()
@Controller('api/v1/invoices')
export class InvoicesController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly invoices: InvoicesService,
    private readonly settlement: SettlementService,
    private readonly reminders: RemindersService,
  ) {}

  @Get()
  @Requires('invoice.view')
  list(@CurrentStaff() staff: Principal, @Query() query: InvoiceQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.invoices.list(tx, query));
  }

  @Get(':id')
  @Requires('invoice.view')
  get(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.invoices.get(tx, id));
  }

  @Post()
  @Requires('invoice.edit')
  @ApiHeader(KEY)
  create(
    @Body() body: CreateInvoiceDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.invoices.create(tx, staff, body, meta));
  }

  @Patch(':id')
  @Requires('invoice.edit')
  update(
    @CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateInvoiceDto, @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.invoices.update(tx, staff, id, body, meta));
  }

  @Post(':id/discard')
  @Requires('invoice.edit')
  @ApiHeader(KEY)
  discard(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.invoices.discard(tx, staff, id, body.version, meta));
  }

  @Post(':id/issue')
  @Requires('invoice.issue')
  @ApiHeader(KEY)
  issue(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.invoices.issue(tx, staff, id, body.version, meta));
  }

  @Post(':id/void')
  @Requires('invoice.void')
  @ApiHeader(KEY)
  void(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VoidInvoiceDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.invoices.void(tx, staff, id, body, meta));
  }

  @Post(':id/payments')
  @Requires('payment.record')
  @ApiHeader(KEY)
  pay(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: RecordPaymentDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.settlement.pay(tx, staff, id, body, meta));
  }

  /** Taking an amount back is an administrator's decision, like handing money back (PO-17). */
  @Post(':id/credit-notes')
  @Requires('payment.refund')
  @ApiHeader(KEY)
  credit(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: CreditNoteDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.settlement.credit(tx, staff, id, body, meta));
  }

  @Post(':id/refunds')
  @Requires('payment.refund')
  @ApiHeader(KEY)
  refund(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: RefundDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.settlement.refund(tx, staff, id, body, meta));
  }

  @Post(':id/reminders')
  @Requires('payment.record')
  @ApiHeader(KEY)
  remind(
    @Param('id', ParseUUIDPipe) id: string, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.reminders.send(tx, staff, id, meta));
  }
}

@ApiTags('settings')
@ApiBearerAuth()
@Controller('api/v1/payment-reminder-rules')
export class ReminderRulesController {
  constructor(
    private readonly db: Database,
    private readonly reminders: RemindersService,
  ) {}

  @Get()
  @Requires('settings.manage')
  get(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reminders.rules(tx));
  }

  @Put()
  @Requires('settings.manage')
  set(@CurrentStaff() staff: Principal, @Body() body: ReminderRulesDto, @Meta() meta: RequestMeta) {
    return this.db.withTenant(staff.tenantId, (tx) => this.reminders.setRules(tx, staff, body.offsetDays, meta));
  }
}

/** The lock on invoices with tax. Whoever sees invoices may see why one cannot be issued. */
@ApiTags('invoices')
@ApiBearerAuth()
@Controller('api/v1/tax-approval')
export class TaxApprovalController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly approval: TaxApprovalService,
  ) {}

  @Get()
  @Requires('invoice.view')
  get(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.approval.get(tx, staff.tenantId));
  }

  @Post()
  @Requires('settings.manage')
  @ApiHeader(KEY)
  approve(
    @Body() body: ApproveTaxDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.approval.approve(tx, staff, body, meta));
  }

  @Post('withdraw')
  @Requires('settings.manage')
  @ApiHeader(KEY)
  withdraw(
    @Body() body: WithdrawTaxDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.approval.withdraw(tx, staff, body, meta));
  }
}
