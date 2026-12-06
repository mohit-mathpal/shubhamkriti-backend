import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  CartPriceResponse,
  CartVariantResponse,
} from '../cart/cart.response.js';
import type { CheckoutErrorCode } from './checkout.errors.js';
import type {
  CheckoutPreviewItem,
  CheckoutPreviewResponse,
  OrderConfirmationResponse,
  PriceChangedResponse,
} from './checkout.service.js';

const fulfilmentMethods = ['SHOWROOM_PICKUP', 'HOME_DELIVERY'];
const errorCodes: CheckoutErrorCode[] = [
  'CART_NOT_FOUND',
  'CART_ALREADY_CHECKED_OUT',
  'CART_EMPTY',
  'PRODUCT_UNAVAILABLE',
  'VARIANT_UNAVAILABLE',
  'INSUFFICIENT_STOCK',
  'PRICE_REQUIRES_INSPECTION',
  'PRICE_CHANGED',
  'INVALID_PRICE_ACKNOWLEDGEMENT',
  'INVALID_FULFILMENT',
  'INVALID_CONTACT',
  'INVALID_ADDRESS',
  'INVALID_IDEMPOTENCY_KEY',
  'IDEMPOTENCY_CONFLICT',
  'CHECKOUT_CONFLICT',
];

export class CheckoutErrorResponse {
  @ApiProperty({ enum: errorCodes }) code!: CheckoutErrorCode;
  @ApiProperty() message!: string;
}
export class CheckoutContactResponse {
  @ApiProperty() recipientName!: string;
  @ApiProperty() phone!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
}
export class CheckoutAddressResponse {
  @ApiProperty() addressLine1!: string;
  @ApiProperty({ type: String, nullable: true }) addressLine2!: string | null;
  @ApiProperty({ type: String, nullable: true }) landmark!: string | null;
  @ApiProperty() locality!: string;
  @ApiProperty() city!: string;
  @ApiProperty({ type: String, nullable: true }) district!: string | null;
  @ApiProperty() state!: string;
  @ApiProperty() postalCode!: string;
  @ApiProperty() countryCode!: string;
}
export class CheckoutProductResponse {
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
}
export class CheckoutAvailabilityResponse {
  @ApiProperty({ enum: ['AVAILABLE', 'INSUFFICIENT_STOCK', 'UNAVAILABLE'] })
  status!: CheckoutPreviewItem['availability']['status'];
  @ApiProperty() stockCheckApplied!: boolean;
  @ApiProperty({ type: Number, nullable: true }) availableQuantity!:
    number | null;
}
export class CheckoutPreviewItemResponse implements CheckoutPreviewItem {
  @ApiProperty({ format: 'uuid' }) itemId!: string;
  @ApiProperty({ format: 'uuid' }) variantId!: string;
  @ApiProperty({ type: CheckoutProductResponse, nullable: true })
  product!: CheckoutProductResponse | null;
  @ApiProperty({ type: CartVariantResponse, nullable: true })
  variant!: CartVariantResponse | null;
  @ApiProperty({
    enum: ['READY_TO_SHIP', 'MADE_TO_ORDER', 'BOTH'],
    nullable: true,
  })
  fulfilmentType!: CheckoutPreviewItem['fulfilmentType'];
  @ApiProperty({ minimum: 1 }) quantity!: number;
  @ApiProperty({ type: CartPriceResponse }) pricing!: CartPriceResponse;
  @ApiProperty({ type: String, nullable: true }) lineTotal!: string | null;
  @ApiProperty({ type: CheckoutAvailabilityResponse })
  availability!: CheckoutAvailabilityResponse;
  @ApiProperty({ type: [CheckoutErrorResponse] })
  errors!: CheckoutErrorResponse[];
}
export class PriceAcknowledgementResponse {
  @ApiProperty({ minLength: 43, maxLength: 43 }) token!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
}
export class CheckoutPreviewResponseDto implements CheckoutPreviewResponse {
  @ApiProperty({ format: 'uuid' }) cartId!: string;
  @ApiProperty({ enum: ['INR'] }) currency!: 'INR';
  @ApiProperty({ enum: fulfilmentMethods })
  fulfilmentMethod!: CheckoutPreviewResponse['fulfilmentMethod'];
  @ApiProperty({ type: CheckoutContactResponse })
  contact!: CheckoutContactResponse;
  @ApiProperty({ type: CheckoutAddressResponse, nullable: true })
  deliveryAddress!: CheckoutAddressResponse | null;
  @ApiProperty({ type: [CheckoutPreviewItemResponse] })
  items!: CheckoutPreviewItemResponse[];
  @ApiProperty({ type: String, nullable: true }) subtotal!: string | null;
  @ApiProperty({ type: String, nullable: true }) total!: string | null;
  @ApiProperty() pricingComplete!: boolean;
  @ApiProperty() canConfirm!: boolean;
  @ApiProperty({ type: [CheckoutErrorResponse] })
  errors!: CheckoutErrorResponse[];
  @ApiProperty({ type: PriceAcknowledgementResponse })
  priceAcknowledgement!: PriceAcknowledgementResponse;
}
export class PriceChangedResponseDto implements PriceChangedResponse {
  @ApiProperty({ enum: ['PRICE_CHANGED'] }) code!: 'PRICE_CHANGED';
  @ApiProperty() message!: string;
  @ApiProperty({ type: CheckoutPreviewResponseDto })
  latestPricing!: CheckoutPreviewResponseDto;
}
export class OrderItemSnapshotResponse {
  @ApiProperty() productName!: string;
  @ApiProperty() sku!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  variant!: OrderConfirmationResponse['items'][number]['variant'];
  @ApiProperty() metalCategory!: string;
  @ApiProperty() netMetalWeight!: string;
  @ApiProperty() weightUnit!: string;
  @ApiProperty() fulfilmentType!: string;
  @ApiProperty({ minimum: 1 }) quantity!: number;
  @ApiProperty() unitPrice!: string;
  @ApiProperty() lineTotal!: string;
}
export class OrderItemResponse extends OrderItemSnapshotResponse {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Current public product image when available',
  })
  imageUrl?: string | null;
}
export class OrderConfirmationResponseDto implements OrderConfirmationResponse {
  @ApiProperty({ format: 'uuid' }) orderId!: string;
  @ApiProperty({
    enum: ['AWAITING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'EXPIRED'],
  })
  orderStatus!: OrderConfirmationResponse['orderStatus'];
  @ApiProperty({ enum: ['UNPAID', 'PAID'] })
  paymentStatus!: OrderConfirmationResponse['paymentStatus'];
  @ApiProperty({ enum: fulfilmentMethods })
  fulfilmentMethod!: OrderConfirmationResponse['fulfilmentMethod'];
  @ApiProperty({ type: CheckoutContactResponse })
  contact!: CheckoutContactResponse;
  @ApiProperty({ type: CheckoutAddressResponse, nullable: true })
  deliveryAddress!: CheckoutAddressResponse | null;
  @ApiProperty({ enum: ['INR'] }) currency!: 'INR';
  @ApiProperty() subtotal!: string;
  @ApiProperty() total!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  reservationExpiresAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: [OrderItemResponse] }) items!: OrderItemResponse[];
}
