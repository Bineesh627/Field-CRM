import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller.js';
import { DashboardService } from './dashboard.service.js';

/** Read-only counts across modules. It calls no other module. */
@Module({ controllers: [DashboardController], providers: [DashboardService] })
export class DashboardModule {}
