import {
  Module,
  type NestModule,
  type MiddlewareConsumer,
} from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { CartModule } from '../cart/cart.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { CommerceNotificationWorker } from './commerce-notification.worker.js';
import { PaymentsService } from './payments.service.js';
import { RazorpayService } from './razorpay.service.js';
import {
  AdminPaymentsController,
  CustomerPaymentsController,
  GuestPaymentsController,
  PaymentRateGuard,
} from './payments.controller.js';
const controllers = [
  AdminPaymentsController,
  CustomerPaymentsController,
  GuestPaymentsController,
];
@Module({
  imports: [AuthModule, CartModule, InventoryModule, PrismaModule],
  controllers,
  providers: [
    CommerceNotificationWorker,
    PaymentsService,
    RazorpayService,
    PaymentRateGuard,
  ],
  exports: [PaymentsService],
})
export class PaymentsModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'private, no-store');
        next();
      })
      .forRoutes(...controllers);
  }
}
