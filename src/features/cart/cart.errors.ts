import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

export type CartErrorCode =
  | 'CART_NOT_FOUND'
  | 'CART_ITEM_NOT_FOUND'
  | 'CART_ALREADY_CHECKED_OUT'
  | 'VARIANT_UNAVAILABLE'
  | 'INVALID_REQUEST'
  | 'INVALID_QUANTITY'
  | 'QUANTITY_LIMIT_EXCEEDED'
  | 'INSUFFICIENT_STOCK'
  | 'CART_CONFLICT';

/** Retain Nest's status/message/error envelope and exception subclasses. */
export function cartError(code: CartErrorCode, message: string) {
  switch (code) {
    case 'CART_NOT_FOUND':
    case 'CART_ITEM_NOT_FOUND':
    case 'VARIANT_UNAVAILABLE':
      return new NotFoundException({
        statusCode: 404,
        error: 'Not Found',
        code,
        message,
      });
    case 'INSUFFICIENT_STOCK':
    case 'CART_ALREADY_CHECKED_OUT':
    case 'CART_CONFLICT':
      return new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code,
        message,
      });
    default:
      return new BadRequestException({
        statusCode: 400,
        error: 'Bad Request',
        code,
        message,
      });
  }
}
