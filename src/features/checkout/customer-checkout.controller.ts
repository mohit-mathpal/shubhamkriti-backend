import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Post,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth,
  ApiTags,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiOkResponse,
  ApiExtraModels,
  getSchemaPath,
  ApiHeader,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/auth.decorators.js';
import { CustomerAuthGuard } from '../auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { CheckoutService } from './checkout.service.js';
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

@Controller('customer/checkout')
@ApiTags('Customer checkout')
@ApiBearerAuth()
@ApiBadRequestResponse({ type: CheckoutErrorResponse })
@ApiNotFoundResponse({ type: CheckoutErrorResponse })
@ApiConflictResponse({ type: CheckoutErrorResponse })
@ApiExtraModels(PriceChangedResponseDto, CheckoutErrorResponse)
@UseGuards(CustomerAuthGuard)
@UseFilters(CheckoutValidationFilter)
export class CustomerCheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  @Post('preview')
  @ApiOkResponse({ type: CheckoutPreviewResponseDto })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  preview(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Body() input: CheckoutRequestDto,
  ) {
    return this.checkout.preview(undefined, input, principal.customerId!);
  }

  @Post('confirm')
  @ApiOkResponse({ type: OrderConfirmationResponseDto })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Client-generated UUIDv4',
  })
  @ApiConflictResponse({
    schema: {
      oneOf: [
        { $ref: getSchemaPath(CheckoutErrorResponse) },
        { $ref: getSchemaPath(PriceChangedResponseDto) },
      ],
    },
  })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async confirm(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() input: CheckoutConfirmationRequestDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.checkout.confirm(
      undefined,
      idempotencyKey,
      input,
      principal.customerId!,
    );
    if ('code' in result && result.code === 'PRICE_CHANGED') {
      response.status(409);
    }
    return result;
  }
}
