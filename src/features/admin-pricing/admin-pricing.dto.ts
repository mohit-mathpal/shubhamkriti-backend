import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsDefined,
  IsEnum,
  IsInt,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  MakingChargeMethod,
  PriceComponentType,
  PricingMode,
  WeightUnit,
} from '../../generated/prisma/enums.js';

function RawString() {
  return applyDecorators(
    Transform(({ obj, key }) => (obj as Record<string, unknown>)[key]),
    IsString(),
  );
}
function DecimalString(digits: number, scale: number) {
  return applyDecorators(
    RawString(),
    Matches(
      new RegExp(`^(?:0|[1-9]\\d{0,${digits - 1}})(?:\\.\\d{1,${scale}})?$`),
    ),
  );
}
function Text(max = 200) {
  return applyDecorators(
    RawString(),
    Matches(/^\S(?:[\s\S]*\S)?$/),
    MaxLength(max),
  );
}
export class PricingCurrencyDto {
  @ValidateIf((_o, value) => value !== undefined)
  @RawString()
  @Equals('INR')
  @ApiPropertyOptional({ enum: ['INR'], default: 'INR' })
  currencyCode?: 'INR';
}
export class AdminMakingChargeDto extends PricingCurrencyDto {
  @IsEnum(MakingChargeMethod)
  @ApiProperty({ enum: MakingChargeMethod })
  method: MakingChargeMethod;

  @DecimalString(13, 6)
  @ApiProperty({
    type: String,
    description: 'Nonnegative decimal(19,6); percentages are 0–100',
  })
  chargeValue: string;
}
export class UpdateMakingChargeDto extends AdminMakingChargeDto {
  @RawString()
  @Matches(/^[a-f0-9]{64}$/)
  @ApiProperty({
    description: 'makingChargeVersion from the latest configuration GET',
  })
  expectedMakingChargeVersion: string;
}
export class PriceComponentDto extends PricingCurrencyDto {
  @IsEnum(PriceComponentType)
  @ApiProperty({ enum: PriceComponentType })
  componentType: PriceComponentType;

  @Text()
  @ApiProperty()
  name: string;

  @DecimalString(15, 4)
  @ApiProperty({
    type: String,
    description:
      'Nonnegative INR decimal(19,4), additive for DYNAMIC pricing only',
  })
  amount: string;
}
export class UpdatePriceComponentDto extends PartialType(PriceComponentDto, {
  skipNullProperties: false,
}) {}

export class ConfigurePricingDto extends PricingCurrencyDto {
  @ValidateIf(
    (o: ConfigurePricingDto) =>
      o.makingChargeRule !== undefined ||
      o.expectedMakingChargeVersion !== undefined,
  )
  @RawString()
  @Matches(/^[a-f0-9]{64}$/)
  @ApiPropertyOptional({
    description:
      'Required with makingChargeRule; use makingChargeVersion from the latest configuration GET.',
  })
  expectedMakingChargeVersion?: string;

  @IsEnum(PricingMode)
  @ApiProperty({ enum: PricingMode })
  pricingMode: PricingMode;

  @ValidateIf(
    (o: ConfigurePricingDto) =>
      o.pricingMode === 'FIXED' || o.fixedSellingPrice !== undefined,
  )
  @DecimalString(15, 4)
  @ApiPropertyOptional({
    type: String,
    description: 'Required and positive for FIXED; omitted for DYNAMIC',
  })
  fixedSellingPrice?: string;

  @ValidateIf((_o, value) => value !== undefined)
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => AdminMakingChargeDto)
  @ApiPropertyOptional({
    type: AdminMakingChargeDto,
    description:
      'Updates the product-wide rule for ALL sibling variants atomically',
  })
  makingChargeRule?: AdminMakingChargeDto;

  @ValidateIf((_o, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(100)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => PriceComponentDto)
  @ApiPropertyOptional({
    type: [PriceComponentDto],
    description:
      'Atomically replaces all variant components; omit to retain them',
  })
  components?: PriceComponentDto[];
}
export class DiamondSpecificationDto {
  @Text() @ApiProperty() cut: string;
  @Text() @ApiProperty() colour: string;
  @Text() @ApiProperty() clarity: string;
  @Text() @ApiProperty() certificationAuthority: string;
  @Text() @ApiProperty() certificateNumber: string;
  @ValidateIf((_o, value) => value !== undefined && value !== null)
  @RawString()
  @MaxLength(10000)
  @ApiPropertyOptional({ type: String, nullable: true })
  otherGradingInformation?: string | null;
}
export class StoneDto {
  @Text()
  @ApiProperty({ description: 'Existing free-text stone type; metadata only' })
  stoneType: string;
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsInt()
  @Min(1)
  @Max(2147483647)
  @ApiProperty()
  quantity: number;

  @ValidateIf((_o, value) => value !== undefined && value !== null)
  @DecimalString(12, 6)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Positive stone weight, separate from net metal weight; provide with weightUnit',
  })
  totalStoneWeight?: string | null;

  @ValidateIf((_o, value) => value !== undefined && value !== null)
  @IsEnum(WeightUnit)
  @ApiPropertyOptional({ enum: WeightUnit, nullable: true })
  weightUnit?: WeightUnit | null;

  @ValidateIf((_o, value) => value !== undefined && value !== null)
  @IsObject()
  @ValidateNested()
  @Type(() => DiamondSpecificationDto)
  @ApiPropertyOptional({
    type: DiamondSpecificationDto,
    nullable: true,
    description: 'Metadata only; null removes existing specification',
  })
  diamond?: DiamondSpecificationDto | null;
}
export class UpdateStoneDto extends PartialType(StoneDto, {
  skipNullProperties: false,
}) {}
export class ListPricingItemsDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  @ApiPropertyOptional({ type: 'integer', default: 1 })
  page = 1;
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @ApiPropertyOptional({ type: 'integer', default: 20 })
  limit = 20;
}
