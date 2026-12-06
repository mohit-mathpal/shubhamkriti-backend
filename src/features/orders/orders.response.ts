import { ApiProperty } from '@nestjs/swagger';
import {
  FulfilmentMethod,
  InventoryReservationStatus,
  OrderStatus,
  PaymentStatus,
} from '../../generated/prisma/enums.js';
import {
  OrderConfirmationResponseDto,
  OrderItemSnapshotResponse,
} from '../checkout/checkout.response.js';

export const ORDER_RESERVATION_STATUSES = [
  'NOT_REQUIRED',
  'ACTIVE',
  'RELEASED',
  'CONSUMED',
  'EXPIRED',
  'MIXED',
  'MISSING',
] as const;

export class OrderReservationSummaryResponse {
  @ApiProperty({
    enum: ORDER_RESERVATION_STATUSES,
    description:
      'Stored reservation state, never inferred from elapsed time. MISSING identifies a stock-tracked item without its reservation.',
  })
  status: (typeof ORDER_RESERVATION_STATUSES)[number];
  @ApiProperty({ description: 'Number of stock-tracked order lines' })
  trackedItemCount: number;
  @ApiProperty() activeCount: number;
  @ApiProperty() releasedCount: number;
  @ApiProperty() consumedCount: number;
  @ApiProperty() expiredCount: number;
  @ApiProperty() missingCount: number;
}

export class OrderReservationResponse {
  @ApiProperty({ enum: InventoryReservationStatus })
  status: InventoryReservationStatus;
  @ApiProperty({ minimum: 1 }) quantity: number;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  releasedAt: string | null;
}

export class AdminOrderItemResponse extends OrderItemSnapshotResponse {
  @ApiProperty({ type: OrderReservationResponse, nullable: true })
  reservation: OrderReservationResponse | null;
}

export class AdminOrderDetailResponse extends OrderConfirmationResponseDto {
  @ApiProperty({ type: [AdminOrderItemResponse] })
  declare items: AdminOrderItemResponse[];
  @ApiProperty({ type: OrderReservationSummaryResponse })
  reservationSummary: OrderReservationSummaryResponse;
}

export class OrderListItemResponse {
  @ApiProperty({ format: 'uuid' }) orderId: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty() recipientName: string;
  @ApiProperty({ enum: ['INR'] }) currency: 'INR';
  @ApiProperty() total: string;
  @ApiProperty({ enum: FulfilmentMethod }) fulfilmentMethod: FulfilmentMethod;
  @ApiProperty({ enum: OrderStatus }) orderStatus: OrderStatus;
  @ApiProperty({ enum: PaymentStatus }) paymentStatus: PaymentStatus;
  @ApiProperty({ format: 'date-time' }) expiresAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  reservationExpiresAt: string | null;
  @ApiProperty({ type: OrderReservationSummaryResponse })
  reservationSummary: OrderReservationSummaryResponse;
}

export class OrderPageResponse {
  @ApiProperty({ type: [OrderListItemResponse] })
  items: OrderListItemResponse[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}

export class OrderNotFoundResponse {
  @ApiProperty({ enum: [404] }) statusCode: 404;
  @ApiProperty({ enum: ['Order was not found'] })
  message: 'Order was not found';
  @ApiProperty({ enum: ['Not Found'] }) error: 'Not Found';
}

export class CustomerOrderItemResponse extends OrderItemSnapshotResponse {
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Current public product image when available; order values remain historical snapshots',
  })
  imageUrl!: string | null;
}
export class CustomerOrderDetailResponse extends OrderConfirmationResponseDto {
  @ApiProperty({ type: [CustomerOrderItemResponse] })
  declare items: CustomerOrderItemResponse[];
}
