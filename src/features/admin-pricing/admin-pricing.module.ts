import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuditService } from '../auth/audit.service.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { AdminPricingController } from './admin-pricing.controller.js';
import { AdminPricingGuard } from './admin-pricing.guard.js';
import { AdminPricingService } from './admin-pricing.service.js';

@Module({
  imports: [PrismaModule, AuthModule, PricingModule],
  controllers: [AdminPricingController],
  providers: [AdminPricingService, AdminPricingGuard, AuditService],
})
export class AdminPricingModule {}
