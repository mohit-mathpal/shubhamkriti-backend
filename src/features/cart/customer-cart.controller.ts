import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
  UseFilters,
} from '@nestjs/common';
import { CurrentUser } from '../auth/auth.decorators.js';
import { CustomerAuthGuard } from '../auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { CartService } from './cart.service.js';
import { AddCartItemDto } from './dto/add-cart-item.dto.js';
import { UpdateCartItemDto } from './dto/update-cart-item.dto.js';
import { CartValidationFilter } from './cart-validation.filter.js';
import {
  ApiBearerAuth,
  ApiTags,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import { CartResponseDto, CartErrorResponse } from './cart.response.js';

@Controller('customer/cart')
@ApiTags('Customer cart')
@ApiBearerAuth()
@ApiBadRequestResponse({ type: CartErrorResponse })
@ApiConflictResponse({ type: CartErrorResponse })
@ApiNotFoundResponse({ type: CartErrorResponse })
@UseGuards(CustomerAuthGuard)
@UseFilters(CartValidationFilter)
export class CustomerCartController {
  constructor(private readonly carts: CartService) {}

  @Post()
  @ApiCreatedResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  create(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.carts.createCustomerCart(principal.customerId!);
  }

  @Get()
  @ApiOkResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  get(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.carts.getCustomerCart(principal.customerId!);
  }

  @Post('items')
  @ApiOkResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  add(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Body() input: AddCartItemDto,
  ) {
    return this.carts.addCustomerItem(
      principal.customerId!,
      input.variantId,
      input.quantity,
    );
  }

  @Patch('items/:itemId')
  @ApiOkResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  update(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() input: UpdateCartItemDto,
  ) {
    return this.carts.updateCustomerItem(
      principal.customerId!,
      itemId,
      input.quantity,
    );
  }

  @Delete('items/:itemId')
  @ApiOkResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  remove(
    @CurrentUser() principal: AuthenticatedPrincipal,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
  ) {
    return this.carts.removeCustomerItem(principal.customerId!, itemId);
  }

  @Delete('items')
  @ApiOkResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  clear(@CurrentUser() principal: AuthenticatedPrincipal) {
    return this.carts.clearCustomerCart(principal.customerId!);
  }
}
