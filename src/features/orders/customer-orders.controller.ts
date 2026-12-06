import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/auth.decorators.js';
import { CustomerAuthGuard } from '../auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { CustomerOrderDetailResponse } from './orders.response.js';
import { OrdersService } from './orders.service.js';

@ApiTags('Customer orders')
@ApiBearerAuth()
@Controller('customer/orders')
@UseGuards(CustomerAuthGuard)
export class CustomerOrdersController {
  constructor(private readonly orders: OrdersService) {}
  @Get(':orderId')
  @ApiOkResponse({ type: CustomerOrderDetailResponse })
  detail(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Param('orderId', new ParseUUIDPipe()) id: string,
  ) {
    return this.orders.customerDetail(id, p.customerId!);
  }
  @Post(':orderId/claim')
  @HttpCode(200)
  @ApiOkResponse({ type: CustomerOrderDetailResponse })
  @ApiHeader({
    name: 'X-Cart-Token',
    required: true,
    description:
      'Original private guest receipt capability; contact matching cannot authorize a claim',
  })
  claim(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Param('orderId', new ParseUUIDPipe()) id: string,
    @Headers('x-cart-token') token?: string,
  ) {
    return this.orders.claim(id, p.customerId!, token);
  }
}
