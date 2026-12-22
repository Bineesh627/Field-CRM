import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { RoleLabelsController } from './role-labels.controller.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [AuditModule],
  controllers: [UsersController, RoleLabelsController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
