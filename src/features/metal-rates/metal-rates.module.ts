import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuditService } from '../auth/audit.service.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { MetalRatesController } from './metal-rates.controller.js';
import { MetalRatesService } from './metal-rates.service.js';

@Module({
  imports: [PrismaModule, AuthModule, PricingModule],
  controllers: [MetalRatesController],
  providers: [MetalRatesService, AuditService],
})
export class MetalRatesModule {}
