import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
  Injectable,
  type CanActivate,
  type ExecutionContext,
  HttpException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
  ApiOkResponse,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import {
  AdminAuthGuard,
  CustomerAuthGuard,
  PermissionGuard,
} from '../auth/auth.guards.js';
import type {
  AuthenticatedPrincipal,
  AuthenticatedRequest,
} from '../auth/auth.types.js';
import {
  CheckoutIntentResponse,
  PaymentSummaryResponse,
  AdminPaymentSummaryResponse,
  AdminRefundResponse,
  PaymentListResponse,
  PaymentExceptionListResponse,
} from './payments.response.js';
import { PaymentsService, type PaymentActor } from './payments.service.js';
import {
  EmptyPaymentDto,
  InitiatePaymentDto,
  PaymentQueryDto,
  RefundDto,
  ResolvePaymentDto,
  VerifyPaymentDto,
} from './payments.dto.js';

@Injectable()
export class PaymentRateGuard implements CanActivate {
  private readonly buckets = new Map<
    string,
    { start: number; count: number }
  >();
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const now = Date.now();
    if (this.buckets.size > 10000)
      for (const [key, value] of this.buckets)
        if (value.start < now - 60000) this.buckets.delete(key);
    const key = request.auth?.subjectId ?? request.ip ?? 'unknown';
    const current = this.buckets.get(key);
    if (current && current.start > now - 60000) {
      if (++current.count > 60)
        throw new HttpException(
          'Too many payment requests. Try again shortly.',
          429,
        );
    } else {
      if (this.buckets.size >= 10000)
        throw new HttpException(
          'Payment service busy. Try again shortly.',
          429,
        );
      this.buckets.set(key, { start: now, count: 1 });
    }
    return true;
  }
}

@ApiTags('Guest payments')
@ApiHeader({ name: 'X-Cart-Token', required: true })
@Controller('orders/:orderId/payments')
@UseGuards(PaymentRateGuard)
export class GuestPaymentsController {
  constructor(private readonly payments: PaymentsService) {}
  @ApiOkResponse({ type: PaymentSummaryResponse })
  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Read owned payment and refund history' })
  summary(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Headers('x-cart-token') token?: string,
  ) {
    return this.payments.summary(id, { guestToken: token });
  }
  @ApiCreatedResponse({ type: CheckoutIntentResponse })
  @Post('initiate')
  @ApiOperation({ summary: 'Initiate full payment only' })
  initiate(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() dto: InitiatePaymentDto,
    @Headers('x-cart-token') token?: string,
  ) {
    return this.payments.initiate(id, dto.idempotencyKey, {
      guestToken: token,
    });
  }
  @ApiCreatedResponse({ type: PaymentSummaryResponse })
  @Post('verify')
  @ApiOperation({
    summary:
      'Verify Checkout signature and fetch captured payment directly from Razorpay',
  })
  verify(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() dto: VerifyPaymentDto,
    @Headers('x-cart-token') token?: string,
  ) {
    return this.payments.verify(id, dto, { guestToken: token });
  }
  @ApiCreatedResponse({ type: PaymentSummaryResponse })
  @Post('refresh')
  @ApiOperation({ summary: 'Recover provider payment status without webhooks' })
  refresh(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() _dto: EmptyPaymentDto,
    @Headers('x-cart-token') token?: string,
  ) {
    return this.payments.refresh(id, { guestToken: token });
  }
}
@ApiTags('Customer payments')
@ApiBearerAuth()
@Controller('customer/orders/:orderId/payments')
@UseGuards(CustomerAuthGuard, PaymentRateGuard)
export class CustomerPaymentsController {
  constructor(private readonly payments: PaymentsService) {}
  @ApiOkResponse({ type: PaymentSummaryResponse })
  @Get()
  @Header('Cache-Control', 'private, no-store')
  summary(
    @Param('orderId', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.summary(id, { customerId: user.customerId });
  }
  @ApiCreatedResponse({ type: CheckoutIntentResponse })
  @Post('initiate')
  initiate(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() dto: InitiatePaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.initiate(id, dto.idempotencyKey, {
      customerId: user.customerId,
    });
  }
  @ApiCreatedResponse({ type: PaymentSummaryResponse })
  @Post('verify')
  verify(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() dto: VerifyPaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.verify(id, dto, { customerId: user.customerId });
  }
  @ApiCreatedResponse({ type: PaymentSummaryResponse })
  @Post('refresh')
  refresh(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() _dto: EmptyPaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.refresh(id, { customerId: user.customerId });
  }
}
@ApiTags('Admin payments')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(AdminAuthGuard, PermissionGuard, PaymentRateGuard)
export class AdminPaymentsController {
  constructor(private readonly payments: PaymentsService) {}
  private actor(user: AuthenticatedPrincipal): PaymentActor {
    return { adminId: user.subjectId };
  }
  @ApiOkResponse({ type: PaymentListResponse })
  @Get('payments')
  @RequirePermissions('payments.read')
  list(@Query() query: PaymentQueryDto) {
    return this.payments.list(query);
  }
  @ApiOkResponse({ type: AdminPaymentSummaryResponse })
  @Get('payments/:paymentId')
  @RequirePermissions('payments.details')
  detail(
    @Param('paymentId', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.detail(id, this.actor(user));
  }
  @ApiOkResponse({ type: AdminPaymentSummaryResponse })
  @Get('orders/:orderId/payments')
  @RequirePermissions('payments.details')
  summary(
    @Param('orderId', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.summary(id, this.actor(user));
  }
  @ApiCreatedResponse({ type: AdminPaymentSummaryResponse })
  @Post('orders/:orderId/payments/refresh')
  @RequirePermissions('payments.refresh')
  refresh(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Body() _dto: EmptyPaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.refresh(id, this.actor(user));
  }
  @ApiCreatedResponse({ type: AdminRefundResponse })
  @Post('orders/:orderId/payments/:paymentId/refunds')
  @RequirePermissions('payments.refund')
  refund(
    @Param('orderId', ParseUUIDPipe) id: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Body() dto: RefundDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.refund(id, paymentId, dto, this.actor(user));
  }
  @ApiOkResponse({ type: AdminRefundResponse })
  @Get('refunds/:refundId')
  @RequirePermissions('payments.details')
  refundDetail(@Param('refundId', ParseUUIDPipe) id: string) {
    return this.payments.refundDetail(id);
  }
  @ApiCreatedResponse({ type: AdminRefundResponse })
  @Post('refunds/:refundId/refresh')
  @RequirePermissions('payments.refresh')
  refreshRefund(
    @Param('refundId', ParseUUIDPipe) id: string,
    @Body() _dto: EmptyPaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.refreshRefund(id, this.actor(user));
  }
  @ApiOkResponse({ type: PaymentExceptionListResponse })
  @Get('payment-exceptions')
  @RequirePermissions('payments.reconciliation.read')
  exceptions(@Query() query: PaymentQueryDto) {
    return this.payments.exceptions(query);
  }
  @Post('payment-exceptions/:exceptionId/resolve')
  @RequirePermissions('payments.reconciliation.resolve')
  resolve(
    @Param('exceptionId', ParseUUIDPipe) id: string,
    @Body() dto: ResolvePaymentDto,
    @CurrentUser() user: AuthenticatedPrincipal,
  ) {
    return this.payments.resolve(id, dto.reason, this.actor(user));
  }
}
