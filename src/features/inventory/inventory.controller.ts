import {
  Controller,
  Body,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import { PERMISSIONS } from '../auth/rbac.constants.js';
import {
  AdjustInventoryDto,
  ListInventoryDto,
  ListInventoryMovementsDto,
} from './inventory.dto.js';
import {
  InventoryOverviewResponse,
  InventoryPageResponse,
  InventoryBalanceResponse,
  InventoryMovementPageResponse,
} from './inventory.response.js';
import { InventoryService } from './inventory.service.js';

@ApiTags('Admin inventory')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  description: 'A live staff bearer session is required',
})
@ApiForbiddenResponse({
  description: 'An approved staff role with inventory.read is required',
})
@ApiBadRequestResponse({
  description: 'Invalid UUID, query value or unsupported field',
})
@Controller('admin/inventory')
@UseGuards(AdminAuthGuard, PermissionGuard)
@RequirePermissions(PERMISSIONS.INVENTORY_READ)
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List variant inventory balances',
    description:
      'Includes inactive variants and unpublished products. Stable SKU/id ordering; reads never initialize or release inventory.',
  })
  @ApiOkResponse({ type: InventoryPageResponse })
  list(@Query() query: ListInventoryDto) {
    return this.inventory.listOverview(query);
  }

  @Get('variants/:variantId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Inspect inventory by variant UUID' })
  @ApiOkResponse({ type: InventoryOverviewResponse })
  @ApiNotFoundResponse({
    description:
      'Variant does not exist; an absent inventory balance is returned as null',
  })
  detail(@Param('variantId', new ParseUUIDPipe()) variantId: string) {
    return this.inventory.getOverview(variantId);
  }

  @Post('variants/:variantId/adjustments')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @RequirePermissions(PERMISSIONS.INVENTORY_READ, PERMISSIONS.INVENTORY_ADJUST)
  @ApiOperation({
    summary: 'Add or deduct available stock with a mandatory reason',
    description:
      'First addition initializes inventory atomically. Requests are not idempotent; never retry automatically.',
  })
  @ApiOkResponse({ type: InventoryBalanceResponse })
  @ApiConflictResponse({
    description:
      'Insufficient available stock, uninitialized deduction or resulting quantity overflow',
  })
  @ApiNotFoundResponse({ description: 'Variant does not exist' })
  adjust(
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Body() input: AdjustInventoryDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.inventory.adjustStock(variantId, input, actor.subjectId);
  }

  @Get('variants/:variantId/movements')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Read movement history',
    description:
      'Newest first (createdAt/id). Before/after values refer to balanceType. Reads do not initialize inventory or release reservations.',
  })
  @ApiOkResponse({ type: InventoryMovementPageResponse })
  @ApiNotFoundResponse({ description: 'Variant does not exist' })
  movements(
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Query() query: ListInventoryMovementsDto,
  ) {
    return this.inventory.listMovements(variantId, query);
  }
}
