import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { InventoryMovementType } from '../../generated/prisma/enums.js';
import { ListProductsDto } from '../catalogue/catalogue.dto.js';

export const INVENTORY_STOCK_STATUSES = [
  'IN_STOCK',
  'OUT_OF_STOCK',
  'NOT_INITIALIZED',
  'NOT_TRACKED',
] as const;
export type InventoryStockStatus = (typeof INVENTORY_STOCK_STATUSES)[number];

export const MAX_INVENTORY_QUANTITY = 2_147_483_647;

export class AdjustInventoryDto {
  @Transform(
    ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key],
  )
  @IsIn(['ADD', 'DEDUCT'])
  @ApiProperty({ enum: ['ADD', 'DEDUCT'] })
  operation: 'ADD' | 'DEDUCT';

  // Restore the wire value so implicit conversion cannot accept true or "1".
  @Transform(
    ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key],
  )
  @IsInt()
  @Min(1)
  @Max(MAX_INVENTORY_QUANTITY)
  @ApiProperty({ type: 'integer', minimum: 1, maximum: MAX_INVENTORY_QUANTITY })
  quantity: number;

  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const value = obj[key];
    return typeof value === 'string' ? value.trim() : value;
  })
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  @ApiProperty({ minLength: 1, maxLength: 1000 })
  reason: string;
}

export class ListInventoryMovementsDto extends PickType(ListProductsDto, [
  'page',
  'limit',
] as const) {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(Object.values(InventoryMovementType))
  @ApiPropertyOptional({ enum: InventoryMovementType })
  movementType?: InventoryMovementType;
}

export class ListInventoryDto extends PickType(ListProductsDto, [
  'page',
  'limit',
  'search',
  'status',
  'fulfilmentType',
] as const) {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  declare search?: string;

  @ValidateIf((_object, value) => value !== undefined)
  // Read the original value: implicit Boolean conversion treats "false" as true.
  @Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
    const value = obj[key];
    return value === 'true' ? true : value === 'false' ? false : value;
  })
  @IsBoolean()
  @ApiPropertyOptional({ type: Boolean })
  isActive?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(INVENTORY_STOCK_STATUSES)
  @ApiPropertyOptional({ enum: INVENTORY_STOCK_STATUSES })
  stockStatus?: InventoryStockStatus;
}
