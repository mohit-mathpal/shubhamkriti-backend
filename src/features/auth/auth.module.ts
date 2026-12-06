import {
  Module,
  type NestModule,
  type MiddlewareConsumer,
} from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import { ConfigService } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { AdminAuthController } from './admin-auth.controller.js';
import { AdminAuthService } from './admin-auth.service.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import {
  AccessGuardService,
  AdminAuthGuard,
  CustomerAuthGuard,
  OptionalCustomerAuthGuard,
  PermissionGuard,
} from './auth.guards.js';
import { AuditService } from './audit.service.js';
import { CustomerAuthController } from './customer-auth.controller.js';
import { CustomerAuthService } from './customer-auth.service.js';
import { CustomerPasswordService } from './customer-password.service.js';
import {
  DevelopmentDeliveryService,
  ExternalDeliveryUnavailableService,
  ResendPasswordResetDeliveryService,
  TwilioSmsDeliveryService,
  OTP_DELIVERY,
  PASSWORD_RESET_DELIVERY,
  otpDeliveryFactory,
  passwordResetDeliveryFactory,
} from './delivery.service.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { RegistrationGrantService } from './registration-grant.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

@Module({
  imports: [PrismaModule],
  controllers: [
    AdminAuthController,
    CustomerAuthController,
    AdminUsersController,
  ],
  providers: [
    AdminAuthService,
    CustomerAuthService,
    CustomerPasswordService,
    AdminUsersService,
    SessionService,
    TokenService,
    PasswordService,
    RegistrationGrantService,
    OtpService,
    AuditService,
    AccessGuardService,
    AdminAuthGuard,
    CustomerAuthGuard,
    OptionalCustomerAuthGuard,
    PermissionGuard,
    DevelopmentDeliveryService,
    ExternalDeliveryUnavailableService,
    TwilioSmsDeliveryService,
    ResendPasswordResetDeliveryService,
    {
      provide: OTP_DELIVERY,
      inject: [
        ConfigService,
        DevelopmentDeliveryService,
        TwilioSmsDeliveryService,
        ExternalDeliveryUnavailableService,
      ],
      useFactory: otpDeliveryFactory,
    },
    {
      provide: PASSWORD_RESET_DELIVERY,
      inject: [
        ConfigService,
        DevelopmentDeliveryService,
        ResendPasswordResetDeliveryService,
        ExternalDeliveryUnavailableService,
      ],
      useFactory: passwordResetDeliveryFactory,
    },
  ],
  exports: [
    DevelopmentDeliveryService,
    ResendPasswordResetDeliveryService,
    AccessGuardService,
    AdminAuthGuard,
    CustomerAuthGuard,
    OptionalCustomerAuthGuard,
    PermissionGuard,
  ],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'private, no-store');
        next();
      })
      .forRoutes(CustomerAuthController);
  }
}
