import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MeController } from './me.controller.js';

@Module({
  imports: [AuditModule],
  controllers: [AuthController, MeController],
  providers: [AuthService],
})
export class AuthModule {}
