// Export the running controller/DTO contract without connecting to a database.
// Run `pnpm build` first. Runtime values and production .env are never loaded.
import 'reflect-metadata';
import { writeFile } from 'node:fs/promises';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { PaymentsModule } from '../dist/features/payments/payments.module.js';
import { InventoryModule } from '../dist/features/inventory/inventory.module.js';
import { CartModule } from '../dist/features/cart/cart.module.js';
import { CheckoutModule } from '../dist/features/checkout/checkout.module.js';
import { OrdersModule } from '../dist/features/orders/orders.module.js';
import { CustomersModule } from '../dist/features/customers/customers.module.js';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { CatalogueModule } from '../dist/features/catalogue/catalogue.module.js';
import { AdminPricingModule } from '../dist/features/admin-pricing/admin-pricing.module.js';
import { MetalRatesModule } from '../dist/features/metal-rates/metal-rates.module.js';
import { PrismaService } from '../dist/prisma/prisma.service.js';
const module = await Test.createTestingModule({ imports: [
  ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, ignoreEnvVars: true, load: [() => ({ RAZORPAY_MODE: 'test', RAZORPAY_KEY_ID: 'rzp_test_documentation', RAZORPAY_KEY_SECRET: 'documentation-only', OTP_DELIVERY_ADAPTER: 'development', PASSWORD_RESET_DELIVERY_ADAPTER: 'development' })] }),
  ScheduleModule.forRoot(), CatalogueModule, AdminPricingModule, MetalRatesModule, InventoryModule, CartModule, CheckoutModule, OrdersModule, CustomersModule, PaymentsModule,
] }).overrideProvider(PrismaService).useValue({}).compile();
const app = module.createNestApplication();
app.setGlobalPrefix('api/v1');
try {
  const config = new DocumentBuilder().setTitle('Shubhamkriti Jewels — Wave 1 Customer Identity').setDescription('Generated from real Nest controllers and DTOs; see WAVE1_API.md for customer ownership, shared frontend shapes and session boundaries.').setVersion('1.0').addBearerAuth().build();
  const document = SwaggerModule.createDocument(app, config);
  await writeFile(new URL('../contracts/openapi.json', import.meta.url), JSON.stringify(document, null, 2) + '\n');
  console.log(`Exported ${Object.keys(document.paths).length} controller paths without database access`);
} finally { await app.close(); }
