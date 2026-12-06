import { CatalogueModule } from '../catalogue/catalogue.module.js';
import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CartCleanupService } from './cart-cleanup.service.js';
import { CartCleanupWorker } from './cart-cleanup.worker.js';
import { CartTokenService } from './cart-token.service.js';
import { CartController } from './cart.controller.js';
import { CustomerCartController } from './customer-cart.controller.js';
import { CartService } from './cart.service.js';

@Module({
  imports: [PrismaModule, PricingModule, AuthModule, CatalogueModule],
  controllers: [CartController, CustomerCartController],
  providers: [
    CartService,
    CartTokenService,
    CartCleanupService,
    CartCleanupWorker,
  ],
  exports: [CartService, CartTokenService],
})
export class CartModule {}
