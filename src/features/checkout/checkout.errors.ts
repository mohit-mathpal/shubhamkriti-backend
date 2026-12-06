import { HttpException, HttpStatus } from '@nestjs/common';

export type CheckoutErrorCode =
  | 'CART_NOT_FOUND'
  | 'CART_ALREADY_CHECKED_OUT'
  | 'CART_EMPTY'
  | 'PRODUCT_UNAVAILABLE'
  | 'VARIANT_UNAVAILABLE'
  | 'INSUFFICIENT_STOCK'
  | 'PRICE_REQUIRES_INSPECTION'
  | 'PRICE_CHANGED'
  | 'INVALID_PRICE_ACKNOWLEDGEMENT'
  | 'INVALID_FULFILMENT'
  | 'INVALID_CONTACT'
  | 'INVALID_ADDRESS'
  | 'INVALID_IDEMPOTENCY_KEY'
  | 'IDEMPOTENCY_CONFLICT'
  | 'CHECKOUT_CONFLICT';

export class CheckoutException extends HttpException {
  constructor(code: CheckoutErrorCode, message: string, status: HttpStatus) {
    super({ code, message }, status);
  }
}
