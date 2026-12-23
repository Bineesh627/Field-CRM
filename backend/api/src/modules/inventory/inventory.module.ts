import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { InventoryController } from './inventory.controller.js';
import { ItemsService } from './items.service.js';
import { PurchasingService } from './purchasing.service.js';
import { StockService } from './stock.service.js';

@Module({
  imports: [AuditModule],
  controllers: [InventoryController],
  providers: [ItemsService, StockService, PurchasingService],
  exports: [StockService],
})
export class InventoryModule {}
