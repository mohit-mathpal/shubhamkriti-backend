import { ApiProperty } from '@nestjs/swagger';
export class CheckoutIntentResponse {
  @ApiProperty({ format: 'uuid' }) attemptId!: string;
  @ApiProperty({ description: 'Public test key only' }) keyId!: string;
  @ApiProperty() providerOrderId!: string;
  @ApiProperty() amountPaise!: number;
  @ApiProperty({ enum: ['INR'] }) currency!: string;
}
export class PaymentAttemptResponse {
  @ApiProperty() id!: string;
  @ApiProperty() attemptNumber!: number;
  @ApiProperty() amountPaise!: number;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) method!: string | null;
  @ApiProperty({ type: String, nullable: true }) failureDescription!:
    string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) verifiedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) capturedAt!: string | null;
}
export class PaymentRefundResponse {
  @ApiProperty() id!: string;
  @ApiProperty() paymentId!: string;
  @ApiProperty() amountPaise!: number;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) providerRefundId!:
    string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty({ type: String, nullable: true }) verifiedAt!: string | null;
}
export class PaymentSummaryResponse {
  @ApiProperty() orderId!: string;
  @ApiProperty() commercialStatus!: string;
  @ApiProperty({ enum: ['UNPAID', 'PAID'] }) paymentStatus!: string;
  @ApiProperty() amountPaise!: number;
  @ApiProperty({ enum: ['INR'] }) currency!: string;
  @ApiProperty() capturedPaise!: number;
  @ApiProperty() refundedPaise!: number;
  @ApiProperty() reservedRefundPaise!: number;
  @ApiProperty() refundablePaise!: number;
  @ApiProperty() refundStatus!: string;
  @ApiProperty() canPay!: boolean;
  @ApiProperty({ type: [PaymentAttemptResponse] })
  attempts!: PaymentAttemptResponse[];
  @ApiProperty({ type: [PaymentRefundResponse] })
  refunds!: PaymentRefundResponse[];
}
export class AdminPaymentAttemptResponse extends PaymentAttemptResponse {
  @ApiProperty({ type: String, nullable: true }) providerPaymentId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) providerOrderId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) providerStatus!: string | null;
  @ApiProperty({ type: Number, nullable: true }) providerAmountPaise!:
    number | null;
  @ApiProperty({ type: String, nullable: true }) providerCurrency!:
    string | null;
}
export class AdminRefundResponse extends PaymentRefundResponse {
  @ApiProperty() reason!: string;
  @ApiProperty({ type: String, nullable: true }) initiatedBy!: string | null;
  @ApiProperty({ type: String, nullable: true }) providerStatus!: string | null;
  @ApiProperty({ type: String, nullable: true }) failureDescription!:
    string | null;
}
export class PaymentExceptionResponse {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() status!: string;
  @ApiProperty() orderId!: string;
  @ApiProperty({ type: String, nullable: true }) providerOrderId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) resolutionReason!:
    string | null;
  @ApiProperty() createdAt!: string;
}
export class OrderPaymentExceptionResponse {
  @ApiProperty() id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) resolutionReason!:
    string | null;
}
export class AdminPaymentSummaryResponse extends PaymentSummaryResponse {
  @ApiProperty({ type: [AdminPaymentAttemptResponse] })
  declare attempts: AdminPaymentAttemptResponse[];
  @ApiProperty({ type: [AdminRefundResponse] })
  declare refunds: AdminRefundResponse[];
  @ApiProperty({ type: [OrderPaymentExceptionResponse] })
  exceptions!: OrderPaymentExceptionResponse[];
}
export class PaymentListItemResponse {
  @ApiProperty() id!: string;
  @ApiProperty() orderId!: string;
  @ApiProperty() amountPaise!: number;
  @ApiProperty() status!: string;
  @ApiProperty({ type: String, nullable: true }) providerPaymentId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) providerOrderId!:
    string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() refundStatus!: string;
}
export class PaymentListResponse {
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty({ type: [PaymentListItemResponse] })
  items!: PaymentListItemResponse[];
}
export class PaymentExceptionListResponse {
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty({ type: [PaymentExceptionResponse] })
  items!: PaymentExceptionResponse[];
}
