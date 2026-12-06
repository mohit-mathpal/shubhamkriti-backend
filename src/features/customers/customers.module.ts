import {
  Module,
  type NestModule,
  type MiddlewareConsumer,
} from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { AuthModule } from '../auth/auth.module.js';
import { CustomerIdentityService } from './customer-identity.service.js';
import {
  CustomerIdentityController,
  AdminCustomersController,
} from './customer-identity.controller.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { CustomersService } from './customers.service.js';

@Module({
  imports: [PrismaModule, AuthModule],
  providers: [CustomersService, CustomerIdentityService],
  controllers: [CustomerIdentityController, AdminCustomersController],
  exports: [CustomersService],
})
export class CustomersModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: Request, res: Response, next: NextFunction) => {
        res.setHeader('Cache-Control', 'private, no-store');
        next();
      })
      .forRoutes(CustomerIdentityController, AdminCustomersController);
  }
}
