import { PaymentsModule } from './features/payments/payments.module.js';
import { AtelierModule } from './features/atelier/atelier.module.js';
import { Module } from '@nestjs/common';
import { AdminPricingModule } from './features/admin-pricing/admin-pricing.module.js';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { validateEnvironment } from './config/environment.validation.js';
import { CartModule } from './features/cart/cart.module.js';
import { CatalogueModule } from './features/catalogue/catalogue.module.js';
import { AuthModule } from './features/auth/auth.module.js';
import { CustomersModule } from './features/customers/customers.module.js';
import { CheckoutModule } from './features/checkout/checkout.module.js';
import { OrdersModule } from './features/orders/orders.module.js';
import { InventoryModule } from './features/inventory/inventory.module.js';
import { MetalRatesModule } from './features/metal-rates/metal-rates.module.js';
import { HealthModule } from './health/health.module.js';
import { PrismaModule } from './prisma/prisma.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      cache: true,
      isGlobal: true,
      validate: validateEnvironment,
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    HealthModule,
    AuthModule,
    CatalogueModule,
    MetalRatesModule,
    AdminPricingModule,
    CartModule,
    InventoryModule,
    CustomersModule,
    CheckoutModule,
    OrdersModule,
    PaymentsModule,
    AtelierModule,
  ],
})
export class AppModule {}
