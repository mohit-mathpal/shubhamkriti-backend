import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MetalCategory } from '../../generated/prisma/enums.js';
import type {
  CartItemResponse,
  CartResponse,
  CreatedGuestCart,
} from './cart.service.js';
import type { CartErrorCode } from './cart.errors.js';

export class CartImageResponse {
  @ApiProperty() url!: string;
  @ApiProperty() altText!: string;
}
export class CartProductResponse {
  @ApiProperty() name!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ enum: MetalCategory }) metalCategory!: MetalCategory;
  @ApiProperty({ type: CartImageResponse, nullable: true })
  primaryImage!: CartImageResponse | null;
}
export class CartOptionResponse {
  @ApiProperty() name!: string;
  @ApiProperty() value!: string;
}
export class CartVariantResponse {
  @ApiProperty() sku!: string;
  @ApiProperty({ type: [CartOptionResponse] }) options!: CartOptionResponse[];
}
export class CartPriceResponse {
  @ApiProperty({ enum: ['AVAILABLE', 'INSPECTION_REQUIRED', 'UNAVAILABLE'] })
  status!: CartItemResponse['pricing']['status'];
  @ApiProperty({ enum: ['INR'] }) currency!: 'INR';
  @ApiProperty({ type: String, nullable: true, example: '1250.00' })
  unitPrice!: string | null;
  @ApiPropertyOptional() message?: string;
}
export class CartAvailabilityResponse {
  @ApiProperty({
    enum: [
      'AVAILABLE',
      'INSUFFICIENT_STOCK',
      'UNAVAILABLE',
      'INSPECTION_REQUIRED',
    ],
  })
  status!: CartItemResponse['availability']['status'];
  @ApiProperty() stockCheckApplied!: boolean;
  @ApiProperty({ type: Number, nullable: true }) availableQuantity!:
    number | null;
}
export class CartItemResponseDto implements CartItemResponse {
  @ApiProperty({ format: 'uuid' }) itemId!: string;
  @ApiProperty({ format: 'uuid' }) variantId!: string;
  @ApiProperty({ type: CartProductResponse, nullable: true })
  product!: CartProductResponse | null;
  @ApiProperty({ type: CartVariantResponse, nullable: true })
  variant!: CartVariantResponse | null;
  @ApiProperty({
    enum: ['READY_TO_SHIP', 'MADE_TO_ORDER', 'BOTH'],
    nullable: true,
  })
  fulfilmentType!: CartItemResponse['fulfilmentType'];
  @ApiProperty({ minimum: 1 }) quantity!: number;
  @ApiProperty({ type: CartPriceResponse }) pricing!: CartPriceResponse;
  @ApiProperty({ type: String, nullable: true, example: '2500.00' })
  lineTotal!: string | null;
  @ApiProperty({ type: CartAvailabilityResponse })
  availability!: CartAvailabilityResponse;
}
export class CartResponseDto implements CartResponse {
  @ApiProperty({ format: 'uuid' }) cartId!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty({ enum: ['INR'] }) currency!: 'INR';
  @ApiProperty({ type: [CartItemResponseDto] }) items!: CartItemResponseDto[];
  @ApiProperty({
    minimum: 1,
    description:
      'Configured maximum quantity per variant, including duplicate additions.',
  })
  maxItemQuantity!: number;
  @ApiProperty({ type: String, nullable: true }) subtotal!: string | null;
  @ApiProperty() pricingComplete!: boolean;
  @ApiProperty() validForCheckoutHandoff!: boolean;
}
export class CreatedGuestCartResponse implements CreatedGuestCart {
  @ApiProperty({
    minLength: 43,
    maxLength: 43,
    description:
      'Server-only bearer secret. Storefront must keep it in an HttpOnly cookie and remove it from browser responses.',
  })
  guestToken!: string;
  @ApiProperty({ type: CartResponseDto }) cart!: CartResponseDto;
}
export class CartErrorResponse {
  @ApiProperty() statusCode!: number;
  @ApiProperty() error!: string;
  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
  })
  message!: string | string[];
  @ApiProperty({
    enum: [
      'CART_NOT_FOUND',
      'CART_ITEM_NOT_FOUND',
      'CART_ALREADY_CHECKED_OUT',
      'VARIANT_UNAVAILABLE',
      'INVALID_REQUEST',
      'INVALID_QUANTITY',
      'QUANTITY_LIMIT_EXCEEDED',
      'INSUFFICIENT_STOCK',
      'CART_CONFLICT',
    ],
  })
  code!: CartErrorCode;
}
