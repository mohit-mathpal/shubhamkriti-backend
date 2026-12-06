import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { InventoryController } from './inventory.controller.js';
import { InventoryExpiryService } from './inventory-expiry.service.js';
import { InventoryExpiryWorker } from './inventory-expiry.worker.js';
import { InventoryService } from './inventory.service.js';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [InventoryController],
  providers: [InventoryService, InventoryExpiryService, InventoryExpiryWorker],
  exports: [InventoryService],
})
export class InventoryModule {}
