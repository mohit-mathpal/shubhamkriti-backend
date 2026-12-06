import { Controller, Get, Header, Headers, Param } from '@nestjs/common';
import {
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { OrderConfirmationResponseDto } from '../checkout/checkout.response.js';
import { OrdersService } from './orders.service.js';
import { OrderNotFoundResponse } from './orders.response.js';

@ApiTags('Guest orders')
@Controller('orders')
export class GuestOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get(':orderId')
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-Cart-Token',
    required: true,
    description:
      'Original guest-cart credential; the order UUID is not authorization',
  })
  @ApiOperation({
    summary: 'Read an owned guest receipt',
    description:
      'Historical and expired orders remain readable with their owning guest-cart credential. The browser recovery period is a Storefront responsibility; this read never extends cart, order or reservation deadlines.',
  })
  @ApiOkResponse({ type: OrderConfirmationResponseDto })
  @ApiNotFoundResponse({
    type: OrderNotFoundResponse,
    description:
      'Uniform response for missing orders, invalid references and absent or incorrect guest ownership',
  })
  receipt(
    @Param('orderId') orderId: string,
    @Headers('x-cart-token') token: string | undefined,
  ) {
    return this.orders.receipt(orderId, token);
  }
}
