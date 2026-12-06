import { expectTypeOf } from 'vitest';
import type {
  AddCartItemRequest,
  UpdateCartItemRequest,
  PublicCart,
  CreatedGuestCart,
  CheckoutPreviewRequest,
  CheckoutConfirmationRequest,
  PublicCheckoutPreview,
  PublicOrderConfirmation,
  CartErrorCode,
  CheckoutErrorCode,
  AdminOrderDetail,
  OrderListItem,
  OrderReservationSummary,
  Page,
  StaffRecoveryRequest,
  StaffPasswordResetRequest,
} from '../contracts/milestone-5a.js';
import type {
  ForgotPasswordDto,
  ResetPasswordDto,
} from '../src/features/auth/dto/auth.dto.js';
import type {
  CartResponse,
  CreatedGuestCart as ServiceGuestCart,
} from '../src/features/cart/cart.service.js';
import type { CartErrorCode as ServiceCartErrorCode } from '../src/features/cart/cart.errors.js';
import type { CheckoutErrorCode as ServiceCheckoutErrorCode } from '../src/features/checkout/checkout.errors.js';
import type { AddCartItemDto } from '../src/features/cart/dto/add-cart-item.dto.js';
import type { UpdateCartItemDto } from '../src/features/cart/dto/update-cart-item.dto.js';
import type {
  CheckoutRequestDto,
  CheckoutConfirmationRequestDto,
} from '../src/features/checkout/dto/checkout-request.dto.js';
import type {
  CheckoutPreviewResponse,
  OrderConfirmationResponse,
} from '../src/features/checkout/checkout.service.js';
import type {
  AdminOrderDetailResponse,
  OrderListItemResponse,
  OrderPageResponse,
  OrderReservationSummaryResponse,
} from '../src/features/orders/orders.response.js';

it('keeps canonical shopping contracts aligned with actual request and response types', () => {
  expectTypeOf<StaffRecoveryRequest>().toEqualTypeOf<ForgotPasswordDto>();
  expectTypeOf<StaffPasswordResetRequest>().toEqualTypeOf<ResetPasswordDto>();
  expectTypeOf<AddCartItemRequest>().toEqualTypeOf<AddCartItemDto>();
  expectTypeOf<UpdateCartItemRequest>().toEqualTypeOf<UpdateCartItemDto>();
  expectTypeOf<PublicCart>().toEqualTypeOf<CartResponse>();
  expectTypeOf<CreatedGuestCart>().toEqualTypeOf<ServiceGuestCart>();
  expectTypeOf<CheckoutPreviewRequest>().toEqualTypeOf<CheckoutRequestDto>();
  expectTypeOf<CheckoutConfirmationRequest>().toEqualTypeOf<CheckoutConfirmationRequestDto>();
  expectTypeOf<PublicCheckoutPreview>().toExtend<CheckoutPreviewResponse>();
  expectTypeOf<CheckoutPreviewResponse>().toExtend<PublicCheckoutPreview>();
  expectTypeOf<OrderConfirmationResponse>().toExtend<PublicOrderConfirmation>();
  expectTypeOf<CartErrorCode>().toEqualTypeOf<ServiceCartErrorCode>();
  expectTypeOf<CheckoutErrorCode>().toEqualTypeOf<ServiceCheckoutErrorCode>();
  expectTypeOf<AdminOrderDetailResponse>().toExtend<AdminOrderDetail>();
  expectTypeOf<OrderListItemResponse>().toEqualTypeOf<OrderListItem>();
  expectTypeOf<OrderPageResponse>().toEqualTypeOf<Page<OrderListItem>>();
  expectTypeOf<OrderReservationSummaryResponse>().toEqualTypeOf<OrderReservationSummary>();
});
