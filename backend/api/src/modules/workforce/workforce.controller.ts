import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import { AttendanceService } from './attendance.service.js';
import { AvailabilityService } from './availability.service.js';
import {
  AttendanceQuery, AvailabilityQuery, CorrectAttendanceDto, CreateShiftDto, LeaveDecisionDto, LeaveQuery,
  RequestLeaveDto, UpdateShiftDto,
} from './dto.js';
import { LeaveService } from './leave.service.js';
import { ShiftsService } from './shifts.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('workforce')
@ApiBearerAuth()
@Controller('api/v1')
export class ScheduleController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly availability: AvailabilityService,
    private readonly shifts: ShiftsService,
  ) {}

  @Get('availability')
  @Requires('schedule.view')
  list(@CurrentStaff() staff: Principal, @Query() query: AvailabilityQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.availability.list(tx, staff, query));
  }

  @Post('shifts')
  @Requires('schedule.manage')
  @ApiHeader(KEY)
  create(
    @Body() body: CreateShiftDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.shifts.create(tx, staff, body, meta));
  }

  @Patch('shifts/:id')
  @Requires('schedule.manage')
  @ApiHeader(KEY)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateShiftDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.shifts.update(tx, staff, id, body, meta));
  }
}

@ApiTags('workforce')
@ApiBearerAuth()
@Controller('api/v1')
export class LeaveController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly leave: LeaveService,
  ) {}

  @Get('leave')
  @Requires('staff.leave.request')
  list(@CurrentStaff() staff: Principal, @Query() query: LeaveQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.leave.list(tx, staff, query));
  }

  @Post('leave')
  @Requires('staff.leave.request')
  @ApiHeader(KEY)
  request(
    @Body() body: RequestLeaveDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.leave.request(tx, staff, body, meta));
  }

  @Post('leave/:id/approve')
  @HttpCode(200)
  @Requires('staff.leave.approve')
  @ApiHeader(KEY)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: LeaveDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.leave.decide(tx, staff, id, 'approved', body, meta));
  }

  @Post('leave/:id/reject')
  @HttpCode(200)
  @Requires('staff.leave.approve')
  @ApiHeader(KEY)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: LeaveDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.leave.decide(tx, staff, id, 'rejected', body, meta));
  }

  @Post('leave/:id/cancel')
  @HttpCode(200)
  @Requires('staff.leave.request')
  @ApiHeader(KEY)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: LeaveDecisionDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.leave.cancel(tx, staff, id, body, meta));
  }
}

@ApiTags('workforce')
@ApiBearerAuth()
@Controller('api/v1')
export class AttendanceController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly attendance: AttendanceService,
  ) {}

  @Get('attendance')
  @Requires('staff.attendance.record')
  list(@CurrentStaff() staff: Principal, @Query() query: AttendanceQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.attendance.list(tx, staff, query));
  }

  @Post('attendance/check-in')
  @Requires('staff.attendance.record')
  @ApiHeader(KEY)
  checkIn(
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.attendance.checkIn(tx, staff));
  }

  @Post('attendance/check-out')
  @HttpCode(200)
  @Requires('staff.attendance.record')
  @ApiHeader(KEY)
  checkOut(
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.attendance.checkOut(tx, staff));
  }

  @Patch('attendance/:id')
  @Requires('staff.attendance.manage')
  @ApiHeader(KEY)
  correct(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CorrectAttendanceDto,
    @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal,
    @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.attendance.correct(tx, staff, id, body, meta));
  }
}
