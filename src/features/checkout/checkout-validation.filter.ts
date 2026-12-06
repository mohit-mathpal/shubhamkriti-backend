import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { CheckoutErrorCode } from './checkout.errors.js';

@Catch(BadRequestException)
export class CheckoutValidationFilter implements ExceptionFilter {
  catch(exception: BadRequestException, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const body = request.body as Record<string, unknown> | undefined;
    const code = this.validationCode(exception, body);
    response.status(exception.getStatus()).json({
      code,
      message: this.message(code),
    });
  }

  private validationCode(
    exception: BadRequestException,
    body: Record<string, unknown> | undefined,
  ): CheckoutErrorCode {
    const response = exception.getResponse();
    const messages =
      typeof response === 'object' && response !== null && 'message' in response
        ? (response as { message?: unknown }).message
        : undefined;
    const validationMessages = (
      Array.isArray(messages)
        ? messages
        : typeof messages === 'string'
          ? [messages]
          : []
    ).map((message) => String(message).toLowerCase());

    if (validationMessages.some((message) => message.includes('fulfilment'))) {
      return 'INVALID_FULFILMENT';
    }
    if (
      validationMessages.some((message) =>
        ['contact', 'recipientname', 'email', 'phone'].some((field) =>
          message.includes(field),
        ),
      )
    ) {
      return 'INVALID_CONTACT';
    }
    if (
      validationMessages.some((message) =>
        [
          'deliveryaddress',
          'addressline',
          'landmark',
          'locality',
          'city',
          'district',
          'state',
          'postalcode',
          'countrycode',
        ].some((field) => message.includes(field)),
      )
    ) {
      return 'INVALID_ADDRESS';
    }
    if (
      body?.fulfilmentMethod !== 'SHOWROOM_PICKUP' &&
      body?.fulfilmentMethod !== 'HOME_DELIVERY'
    ) {
      return 'INVALID_FULFILMENT';
    }
    if (typeof body.contact !== 'object' || body.contact === null) {
      return 'INVALID_CONTACT';
    }
    if (body.fulfilmentMethod === 'HOME_DELIVERY') {
      return 'INVALID_ADDRESS';
    }
    return 'CHECKOUT_CONFLICT';
  }

  private message(code: CheckoutErrorCode): string {
    switch (code) {
      case 'INVALID_FULFILMENT':
        return 'Fulfilment details are invalid';
      case 'INVALID_CONTACT':
        return 'Contact details are invalid';
      case 'INVALID_ADDRESS':
        return 'Delivery address is invalid';
      default:
        return 'Checkout request is invalid';
    }
  }
}
