import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Post,
  Res,
  UseFilters,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  CheckoutService,
  type CheckoutPreviewResponse,
  type OrderConfirmationResponse,
  type PriceChangedResponse,
} from './checkout.service.js';
import {
  CheckoutConfirmationRequestDto,
  CheckoutRequestDto,
} from './dto/checkout-request.dto.js';
import { CheckoutValidationFilter } from './checkout-validation.filter.js';
import {
  CheckoutPreviewResponseDto,
  OrderConfirmationResponseDto,
  PriceChangedResponseDto,
  CheckoutErrorResponse,
} from './checkout.response.js';

const CART_TOKEN_HEADER = 'x-cart-token';
const IDEMPOTENCY_HEADER = 'idempotency-key';

@ApiTags('Checkout')
@ApiBadRequestResponse({ type: CheckoutErrorResponse })
@ApiNotFoundResponse({ type: CheckoutErrorResponse })
@ApiConflictResponse({ type: CheckoutErrorResponse })
@ApiExtraModels(PriceChangedResponseDto, CheckoutErrorResponse)
@Controller('checkout')
@UseFilters(CheckoutValidationFilter)
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: CART_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'Preview and validate the current guest cart' })
  @ApiOkResponse({
    type: CheckoutPreviewResponseDto,
    description: 'Current server-priced checkout preview.',
  })
  preview(
    @Headers(CART_TOKEN_HEADER) token: string | undefined,
    @Body() input: CheckoutRequestDto,
  ): Promise<CheckoutPreviewResponse> {
    return this.checkout.preview(token, input);
  }

  @Post('confirm')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: CART_TOKEN_HEADER, required: true })
  @ApiHeader({
    name: IDEMPOTENCY_HEADER,
    required: true,
    description: 'Client-generated UUIDv4',
  })
  @ApiOperation({ summary: 'Create one unpaid order and reserve stock' })
  @ApiOkResponse({
    type: OrderConfirmationResponseDto,
    description:
      'Idempotent order confirmation; not exposed by the 6C Storefront.',
  })
  @ApiConflictResponse({
    schema: {
      oneOf: [
        { $ref: getSchemaPath(CheckoutErrorResponse) },
        { $ref: getSchemaPath(PriceChangedResponseDto) },
      ],
    },
  })
  async confirm(
    @Headers(CART_TOKEN_HEADER) token: string | undefined,
    @Headers(IDEMPOTENCY_HEADER) idempotencyKey: string | undefined,
    @Body() input: CheckoutConfirmationRequestDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OrderConfirmationResponse | PriceChangedResponse> {
    const result = await this.checkout.confirm(token, idempotencyKey, input);
    if ('code' in result && result.code === 'PRICE_CHANGED') {
      response.status(409);
    }
    return result;
  }
}
