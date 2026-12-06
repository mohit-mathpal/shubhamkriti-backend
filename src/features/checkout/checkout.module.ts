import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CartModule } from '../cart/cart.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CheckoutController } from './checkout.controller.js';
import { CustomerCheckoutController } from './customer-checkout.controller.js';
import { CheckoutService } from './checkout.service.js';
import { CheckoutPriceAcknowledgementService } from './checkout-price-acknowledgement.service.js';
import { OrderExpiryService } from './order-expiry.service.js';
import { OrderExpiryWorker } from './order-expiry.worker.js';

@Module({
  imports: [
    PrismaModule,
    AuthModule,
    CartModule,
    PricingModule,
    InventoryModule,
    OrdersModule,
  ],
  controllers: [CheckoutController, CustomerCheckoutController],
  providers: [
    CheckoutService,
    CheckoutPriceAcknowledgementService,
    OrderExpiryService,
    OrderExpiryWorker,
  ],
})
export class CheckoutModule {}
