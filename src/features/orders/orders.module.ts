import {
  Module,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CartTokenService } from '../cart/cart-token.service.js';
import { GuestOrdersController } from './guest-orders.controller.js';
import { OrdersController } from './orders.controller.js';
import { OrdersService } from './orders.service.js';
import { CustomerOrdersController } from './customer-orders.controller.js';
import { CatalogueModule } from '../catalogue/catalogue.module.js';

@Module({
  imports: [PrismaModule, AuthModule, CatalogueModule],
  controllers: [
    OrdersController,
    GuestOrdersController,
    CustomerOrdersController,
  ],
  providers: [OrdersService, CartTokenService],
  exports: [OrdersService],
})
export class OrdersModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // Middleware also covers validation/authentication failures before handlers run.
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'no-store');
        next();
      })
      .forRoutes(
        OrdersController,
        GuestOrdersController,
        CustomerOrdersController,
      );
  }
}
