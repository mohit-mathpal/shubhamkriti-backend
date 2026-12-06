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
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import {
  AdminAuthGuard,
  CustomerAuthGuard,
  PermissionGuard,
} from '../auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import { CustomersService } from './customers.service.js';
import {
  CustomerIdentityService,
  addressResponse,
} from './customer-identity.service.js';
import {
  CustomerAddressInputDto,
  CustomerDirectoryDto,
  CustomerPageDto,
  UpdateCustomerAddressDto,
  UpdateCustomerProfileDto,
} from './customer-identity.dto.js';
import {
  CustomerProfileResponse,
  CustomerAddressResponse,
  CustomerDirectoryResponse,
  CustomerDetailResponse,
  CustomerOrderPageResponse,
} from './customer-identity.response.js';

@ApiTags('Customer account')
@ApiBearerAuth()
@Controller('customer')
@UseGuards(CustomerAuthGuard)
export class CustomerIdentityController {
  constructor(
    private readonly identity: CustomerIdentityService,
    private readonly customers: CustomersService,
  ) {}
  @Get('profile')
  @ApiOkResponse({ type: CustomerProfileResponse })
  @Header('Cache-Control', 'no-store')
  profile(@CurrentUser() p: AuthenticatedPrincipal) {
    return this.identity.profile(p.customerId!);
  }
  @Patch('profile')
  @ApiOkResponse({ type: CustomerProfileResponse })
  update(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Body() input: UpdateCustomerProfileDto,
  ) {
    return this.identity.update(p.customerId!, input);
  }
  @Get('addresses')
  @ApiOkResponse({ type: [CustomerAddressResponse] })
  @Header('Cache-Control', 'no-store')
  addresses(@CurrentUser() p: AuthenticatedPrincipal) {
    return this.identity.addresses(p.customerId!);
  }
  @Delete('addresses/default')
  @HttpCode(204)
  clearDefault(@CurrentUser() p: AuthenticatedPrincipal) {
    return this.customers.clearDefaultAddress(p.customerId!);
  }
  @Get('addresses/:addressId')
  @ApiOkResponse({ type: CustomerAddressResponse })
  address(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Param('addressId', new ParseUUIDPipe()) id: string,
  ) {
    return this.identity.address(p.customerId!, id);
  }
  @Post('addresses')
  @ApiCreatedResponse({ type: CustomerAddressResponse })
  async create(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Body() input: CustomerAddressInputDto,
  ) {
    return addressResponse(
      await this.customers.addAddress(p.customerId!, input),
    );
  }
  @Patch('addresses/:addressId')
  @ApiOkResponse({ type: CustomerAddressResponse })
  async edit(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Param('addressId', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateCustomerAddressDto,
  ) {
    return addressResponse(
      await this.customers.updateAddress(p.customerId!, id, input),
    );
  }
  @Delete('addresses/:addressId')
  @HttpCode(204)
  async remove(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Param('addressId', new ParseUUIDPipe()) id: string,
  ) {
    await this.customers.deactivateAddress(p.customerId!, id);
  }
  @Put('addresses/:addressId/default')
  @ApiOkResponse({ type: CustomerAddressResponse })
  async setDefault(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Param('addressId', new ParseUUIDPipe()) id: string,
  ) {
    return addressResponse(
      await this.customers.setDefaultAddress(p.customerId!, id),
    );
  }
  @Get('orders')
  @ApiOkResponse({ type: CustomerOrderPageResponse })
  orders(
    @CurrentUser() p: AuthenticatedPrincipal,
    @Query() query: CustomerPageDto,
  ) {
    return this.identity.orders(p.customerId!, query);
  }
}

@ApiTags('Admin customers')
@ApiBearerAuth()
@Controller('admin/customers')
@UseGuards(AdminAuthGuard, PermissionGuard)
@RequirePermissions(PERMISSIONS.CUSTOMERS_READ)
export class AdminCustomersController {
  constructor(private readonly identity: CustomerIdentityService) {}
  @Get()
  @ApiOkResponse({ type: CustomerDirectoryResponse })
  list(@Query() query: CustomerDirectoryDto) {
    return this.identity.directory(query);
  }
  @Get(':customerId')
  @ApiOkResponse({ type: CustomerDetailResponse })
  detail(@Param('customerId', new ParseUUIDPipe()) id: string) {
    return this.identity.detail(id);
  }
  @Get(':customerId/addresses')
  @ApiOkResponse({ type: [CustomerAddressResponse] })
  async addresses(@Param('customerId', new ParseUUIDPipe()) id: string) {
    await this.identity.profile(id);
    return this.identity.addresses(id);
  }
  @Get(':customerId/orders')
  @RequirePermissions(PERMISSIONS.CUSTOMERS_READ, PERMISSIONS.ORDERS_READ)
  @ApiOkResponse({ type: CustomerOrderPageResponse })
  async orders(
    @Param('customerId', new ParseUUIDPipe()) id: string,
    @Query() query: CustomerPageDto,
  ) {
    await this.identity.profile(id);
    return this.identity.orders(id, query);
  }
}
