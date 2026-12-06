import { ApiProperty } from '@nestjs/swagger';
import {
  FulfilmentType,
  ProductStatus,
  InventoryMovementType,
} from '../../generated/prisma/enums.js';
import {
  INVENTORY_STOCK_STATUSES,
  type InventoryStockStatus,
} from './inventory.dto.js';

class InventoryProductResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
  @ApiProperty({ enum: ProductStatus }) status: ProductStatus;
  @ApiProperty({ enum: FulfilmentType }) fulfilmentType: FulfilmentType;
}
class InventoryVariantResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() sku: string;
  @ApiProperty() isActive: boolean;
}
export class InventoryBalanceResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) variantId: string;
  @ApiProperty() quantityOnHand: number;
  @ApiProperty() quantityReserved: number;
  @ApiProperty() availableQuantity: number;
}
export class InventoryOverviewResponse {
  @ApiProperty({ type: InventoryProductResponse })
  product: InventoryProductResponse;
  @ApiProperty({ type: InventoryVariantResponse })
  variant: InventoryVariantResponse;
  @ApiProperty({ type: InventoryBalanceResponse, nullable: true })
  inventory: InventoryBalanceResponse | null;
  @ApiProperty({ enum: INVENTORY_STOCK_STATUSES })
  stockStatus: InventoryStockStatus;
}
export class InventoryPageResponse {
  @ApiProperty({ type: [InventoryOverviewResponse] })
  items: InventoryOverviewResponse[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}

class InventoryMovementResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) inventoryId: string;
  @ApiProperty({ enum: InventoryMovementType })
  movementType: InventoryMovementType;
  @ApiProperty({ enum: ['ON_HAND', 'RESERVED'] }) balanceType:
    'ON_HAND' | 'RESERVED';
  @ApiProperty() quantity: number;
  @ApiProperty() quantityBefore: number;
  @ApiProperty() quantityAfter: number;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  @ApiProperty({ type: String, nullable: true }) referenceType: string | null;
  @ApiProperty({ type: String, nullable: true }) referenceId: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) actorStaffId:
    string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: Date;
}

export class InventoryMovementPageResponse {
  @ApiProperty({ type: [InventoryMovementResponse] })
  items: InventoryMovementResponse[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}
