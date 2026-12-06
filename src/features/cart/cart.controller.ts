import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseFilters,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CartService, type CartResponse } from './cart.service.js';
import { AddCartItemDto } from './dto/add-cart-item.dto.js';
import { UpdateCartItemDto } from './dto/update-cart-item.dto.js';
import { CartValidationFilter } from './cart-validation.filter.js';
import {
  CartResponseDto,
  CreatedGuestCartResponse,
  CartErrorResponse,
} from './cart.response.js';

const TOKEN_HEADER = 'x-cart-token';

@ApiTags('Cart')
@ApiBadRequestResponse({ type: CartErrorResponse })
@ApiConflictResponse({ type: CartErrorResponse })
@ApiNotFoundResponse({ type: CartErrorResponse })
@Controller()
@UseFilters(CartValidationFilter)
export class CartController {
  constructor(private readonly carts: CartService) {}

  @Post('carts/guest')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Initialize a guest cart' })
  @ApiCreatedResponse({
    type: CreatedGuestCartResponse,
    description: 'Guest token is returned only here.',
  })
  createGuestCart() {
    return this.carts.createGuestCart();
  }

  @Get('cart')
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: TOKEN_HEADER, required: true })
  @ApiOkResponse({
    type: CartResponseDto,
    description: 'Current, revalidated cart.',
  })
  @ApiNotFoundResponse({
    type: CartErrorResponse,
    description: 'Token is invalid or cart has expired.',
  })
  getCart(@Headers(TOKEN_HEADER) token: string | undefined) {
    return this.carts.getGuestCart(token);
  }

  @Post('cart/items')
  @ApiOkResponse({ type: CartResponseDto })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: TOKEN_HEADER, required: true })
  addItem(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Body() input: AddCartItemDto,
  ): Promise<CartResponse> {
    return this.carts.addItem(token, input.variantId, input.quantity);
  }

  @Patch('cart/items/:itemId')
  @ApiOkResponse({ type: CartResponseDto })
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: TOKEN_HEADER, required: true })
  updateItem(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
    @Body() input: UpdateCartItemDto,
  ): Promise<CartResponse> {
    return this.carts.updateItem(token, itemId, input.quantity);
  }

  @Delete('cart/items/:itemId')
  @ApiOkResponse({ type: CartResponseDto })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: TOKEN_HEADER, required: true })
  removeItem(
    @Headers(TOKEN_HEADER) token: string | undefined,
    @Param('itemId', new ParseUUIDPipe()) itemId: string,
  ): Promise<CartResponse> {
    return this.carts.removeItem(token, itemId);
  }

  @Delete('cart/items')
  @ApiOkResponse({ type: CartResponseDto })
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: TOKEN_HEADER, required: true })
  clearCart(
    @Headers(TOKEN_HEADER) token: string | undefined,
  ): Promise<CartResponse> {
    return this.carts.clearCart(token);
  }
}
