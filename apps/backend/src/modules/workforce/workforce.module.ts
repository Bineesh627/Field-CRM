import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { UsersModule } from '../users/users.module.js';
import { AttendanceService } from './attendance.service.js';
import { AvailabilityService } from './availability.service.js';
import { LeaveService } from './leave.service.js';
import { ShiftsService } from './shifts.service.js';
import { AttendanceController, LeaveController, ScheduleController } from './workforce.controller.js';

@Module({
  imports: [AuditModule, UsersModule],
  controllers: [ScheduleController, LeaveController, AttendanceController],
  providers: [AvailabilityService, ShiftsService, LeaveService, AttendanceService],
  exports: [AvailabilityService],
})
export class WorkforceModule {}
