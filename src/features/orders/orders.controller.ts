import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RequirePermissions } from '../auth/auth.decorators.js';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import { ListOrdersDto } from './orders.dto.js';
import {
  AdminOrderDetailResponse,
  OrderPageResponse,
} from './orders.response.js';
import { OrdersService } from './orders.service.js';

@ApiTags('Admin orders')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  description: 'A live staff bearer session is required',
})
@ApiForbiddenResponse({
  description: 'An approved staff role with orders.read is required',
})
@ApiBadRequestResponse({
  description: 'Invalid UUID, query, date range or unsupported field',
})
@Controller('admin/orders')
@UseGuards(AdminAuthGuard, PermissionGuard)
@RequirePermissions(PERMISSIONS.ORDERS_READ)
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List historical orders',
    description:
      'Newest creation first, with internal UUID as deterministic tie-breaker. Reads do not expire or release reservations.',
  })
  @ApiOkResponse({ type: OrderPageResponse })
  list(@Query() query: ListOrdersDto) {
    return this.orders.list(query);
  }

  @Get(':orderId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read an order using its public UUID' })
  @ApiOkResponse({ type: AdminOrderDetailResponse })
  @ApiNotFoundResponse({ description: 'Order was not found' })
  detail(@Param('orderId', new ParseUUIDPipe()) orderId: string) {
    return this.orders.detail(orderId);
  }
}
