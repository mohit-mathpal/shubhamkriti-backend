import {
  ArgumentsHost,
  BadRequestException,
  Catch,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';

@Catch(BadRequestException)
export class CartValidationFilter implements ExceptionFilter {
  catch(exception: BadRequestException, host: ArgumentsHost): void {
    const payload = exception.getResponse();
    const body =
      typeof payload === 'object' && payload !== null
        ? (payload as Record<string, unknown>)
        : { message: payload };
    const messages = Array.isArray(body.message)
      ? body.message
      : [body.message];
    const code =
      body.code ??
      (messages.some((message) => String(message).startsWith('quantity '))
        ? 'INVALID_QUANTITY'
        : 'INVALID_REQUEST');
    host
      .switchToHttp()
      .getResponse<Response>()
      .set('Cache-Control', 'no-store')
      .status(400)
      .json({ statusCode: 400, error: 'Bad Request', ...body, code });
  }
}
