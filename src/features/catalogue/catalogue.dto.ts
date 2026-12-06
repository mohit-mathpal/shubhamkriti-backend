import {
  ApiProperty,
  ApiPropertyOptional,
  PartialType,
  OmitType,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  CategoryStatus,
  FulfilmentType,
  MetalCategory,
  MetalFamily,
  ProductStatus,
  WeightUnit,
  PricingMode,
  MakingChargeMethod,
} from '../../generated/prisma/enums.js';

export class CategoryDto {
  @IsString()
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  @MaxLength(200)
  @ApiProperty()
  name: string;
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @MaxLength(200)
  @ApiProperty()
  slug: string;
  @ValidateIf((_o, v) => v !== undefined)
  @IsString()
  @MaxLength(10000)
  @ApiPropertyOptional()
  description?: string;
  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsUUID()
  @ApiPropertyOptional()
  parentId?: string | null;
  @ValidateIf((_o, v) => v !== undefined)
  @IsEnum(CategoryStatus)
  @ApiPropertyOptional()
  status?: CategoryStatus;
}
export class UpdateCategoryDto extends PartialType(CategoryDto, {
  skipNullProperties: false,
}) {}
export class JewelleryGroupDto extends OmitType(CategoryDto, [
  'parentId',
] as const) {
  @ValidateIf((_o, v) => v !== undefined)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  @ApiPropertyOptional({ type: 'integer', default: 0 })
  displayOrder?: number;

  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsEnum(MetalFamily)
  @ApiPropertyOptional({ enum: MetalFamily, nullable: true })
  metalFamily?: MetalFamily | null;
}
export class UpdateJewelleryGroupDto extends PartialType(JewelleryGroupDto, {
  skipNullProperties: false,
}) {}
export class PricingDto {
  @IsEnum(PricingMode) @ApiProperty() pricingMode: PricingMode;
  @ValidateIf(
    (o: PricingDto) =>
      o.pricingMode === 'FIXED' || o.fixedSellingPrice !== undefined,
  )
  @IsString()
  @Matches(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/)
  @ApiPropertyOptional()
  fixedSellingPrice?: string;
}
export class MakingChargeDto {
  @IsEnum(MakingChargeMethod) @ApiProperty() method: MakingChargeMethod;
  @IsString()
  @Matches(/^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/)
  @ApiProperty()
  chargeValue: string;
}
export class CatalogueStoneDto {
  @IsString()
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  @MaxLength(80)
  @ApiProperty()
  stoneType: string;

  @IsString()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/)
  @ApiProperty({ description: 'Total stone weight in carats' })
  totalStoneWeight: string;
}

export class VariantDto {
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsInt()
  @Min(0)
  @Max(2147483647)
  @ApiPropertyOptional({
    type: 'integer',
    minimum: 0,
    maximum: 2147483647,
    description:
      'Initial stock quantity. Requires inventory.read and inventory.adjust. Positive stock is unavailable for made-to-order products.',
  })
  initialQuantity?: number;
  @IsString()
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  @MaxLength(100)
  @ApiProperty()
  sku: string;
  @IsString()
  @Matches(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/)
  @ApiProperty()
  netMetalWeight: string;
  @IsEnum(WeightUnit) @ApiProperty() weightUnit: WeightUnit;
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  @ApiPropertyOptional()
  isDefault?: boolean;
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  @ApiPropertyOptional()
  isActive?: boolean;
  @IsDefined()
  @ValidateNested()
  @Type(() => PricingDto)
  @ApiProperty()
  pricing: PricingDto;
  @ValidateIf((_o, v) => v !== undefined)
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  @ApiPropertyOptional()
  optionValueIds?: string[];

  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsInt()
  @Min(6)
  @Max(30)
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 6,
    maximum: 30,
  })
  ringSize?: number | null;

  @ValidateIf((_o, v) => v !== undefined && v !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => CatalogueStoneDto)
  @ApiPropertyOptional({ type: CatalogueStoneDto, nullable: true })
  catalogueStone?: CatalogueStoneDto | null;
}
export class UpdateVariantDto extends PartialType(
  OmitType(VariantDto, ['pricing', 'initialQuantity'] as const),
  { skipNullProperties: false },
) {}
export class ProductDto {
  @ValidateIf((_o, v) => v !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(6, { each: true })
  @Max(30, { each: true })
  @ApiPropertyOptional({
    type: [Number],
    description:
      'Indian ring sizes in order, with the first size assigned to the initial variant',
  })
  ringSizes?: number[];

  @IsUUID() @ApiProperty() categoryId: string;
  @ValidateIf((_o, v) => v !== undefined)
  @IsArray()
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  @ApiPropertyOptional({
    type: [String],
    description:
      'Active jewellery groups. At least one is required to publish.',
  })
  jewelleryGroupIds?: string[];
  @IsString()
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  @MaxLength(200)
  @ApiProperty()
  name: string;
  @ValidateIf((_o, v) => v !== undefined)
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  @MaxLength(200)
  @ApiPropertyOptional({
    description:
      'Generated from the product name when omitted on creation. Omitted updates retain the existing slug.',
  })
  slug?: string;
  @IsString() @MaxLength(20000) @ApiProperty() description: string;
  @IsEnum(MetalCategory) @ApiProperty() metalCategory: MetalCategory;
  @IsEnum(FulfilmentType) @ApiProperty() fulfilmentType: FulfilmentType;
  @ValidateIf((_o, v) => v !== undefined)
  @IsEnum({ DRAFT: 'DRAFT', ACTIVE: 'ACTIVE' })
  @ApiPropertyOptional()
  status?: 'DRAFT' | 'ACTIVE';
  @IsDefined()
  @ValidateNested()
  @Type(() => VariantDto)
  @ApiProperty()
  initialVariant: VariantDto;
  @IsDefined()
  @ValidateNested()
  @Type(() => MakingChargeDto)
  @ApiProperty()
  makingChargeRule: MakingChargeDto;
}
export class UpdateProductDto extends PartialType(
  OmitType(ProductDto, [
    'initialVariant',
    'makingChargeRule',
    'ringSizes',
  ] as const),
  { skipNullProperties: false },
) {}
export class ListProductsDto {
  @ValidateIf((_o, v) => v !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  @ApiPropertyOptional({
    type: 'integer',
    default: 1,
    minimum: 1,
    maximum: 1000000,
  })
  page = 1;
  @ValidateIf((_o, v) => v !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({
    type: 'integer',
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  limit = 20;
  @ValidateIf((_o, v) => v !== undefined)
  @IsUUID()
  @ApiPropertyOptional()
  categoryId?: string;
  @ValidateIf((_o, v) => v !== undefined)
  @IsUUID()
  @ApiPropertyOptional({ format: 'uuid' })
  jewelleryGroupId?: string;
  @ValidateIf((_o, v) => v !== undefined)
  @IsEnum(MetalFamily)
  @ApiPropertyOptional({ enum: MetalFamily })
  metalFamily?: MetalFamily;
  @ValidateIf((_o, v) => v !== undefined)
  @IsEnum(ProductStatus)
  @ApiPropertyOptional({ enum: ProductStatus })
  status?: ProductStatus;
  @ValidateIf((_o, v) => v !== undefined)
  @IsEnum(MetalCategory)
  @ApiPropertyOptional({ enum: MetalCategory })
  metalCategory?: MetalCategory;
  @ValidateIf((_o, v) => v !== undefined)
  @IsEnum(FulfilmentType)
  @ApiPropertyOptional({ enum: FulfilmentType })
  fulfilmentType?: FulfilmentType;
  @ValidateIf((_o, v) => v !== undefined)
  @IsString()
  @MaxLength(200)
  @ApiPropertyOptional()
  search?: string;
}
export class MediaDto {
  // Stable application delivery handle for both providers. Cloudinary URLs are
  // constructed only in the public projection, never accepted from a client.
  @IsString()
  @MaxLength(1000)
  @Matches(
    /^\/media\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:jpg|jpeg|png|webp|avif)$/,
  )
  @ApiProperty()
  mediaUrl: string;
  @IsString()
  @Matches(/^\S(?:[\s\S]*\S)?$/)
  @MaxLength(500)
  @ApiProperty()
  altText: string;
  @IsInt() @Min(0) @Max(2147483647) @ApiProperty() displayOrder: number;
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  @ApiPropertyOptional()
  isPrimary?: boolean;
}
export class UpdateMediaDto extends PartialType(
  OmitType(MediaDto, ['mediaUrl'] as const),
  { skipNullProperties: false },
) {}

export class UploadMediaDto extends OmitType(MediaDto, [
  'mediaUrl',
  'isPrimary',
] as const) {
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ obj, key }) => {
    const value = (obj as Record<string, unknown>)[key];
    return value === 'true' ? true : value === 'false' ? false : value;
  })
  @IsBoolean()
  @ApiPropertyOptional({ type: Boolean })
  isPrimary?: boolean;
}
