import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import {
  MetalCategory,
  PricingMode,
  WeightUnit,
} from '../../generated/prisma/enums.js';
import {
  AdminMakingChargeDto,
  DiamondSpecificationDto,
  PriceComponentDto,
  StoneDto,
} from './admin-pricing.dto.js';

export class PricingRecordResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) variantId: string;
  @ApiProperty({ enum: PricingMode }) pricingMode: string;
  @ApiProperty({ enum: ['INR'] }) currencyCode: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Stored decimal(19,4); null in DYNAMIC mode',
  })
  fixedSellingPrice: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}
export class MakingChargeResponseDto extends AdminMakingChargeDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}
export class PricingConfigurationResponseDto {
  @ApiProperty({
    description:
      'Opaque concurrency token for product-wide making-charge updates',
  })
  makingChargeVersion: string;
  @ApiProperty({ format: 'uuid' }) productId: string;
  @ApiProperty({ format: 'uuid' }) variantId: string;
  @ApiProperty({ enum: MetalCategory }) metalCategory: string;
  @ApiProperty({ type: String, example: '2.500000' }) netMetalWeight: string;
  @ApiProperty({ enum: WeightUnit }) weightUnit: string;
  @ApiProperty({ type: PricingRecordResponseDto, nullable: true })
  pricing: PricingRecordResponseDto | null;
  @ApiProperty({ type: MakingChargeResponseDto, nullable: true })
  makingChargeRule: MakingChargeResponseDto | null;
  @ApiProperty({ enum: ['PRODUCT'] }) makingChargeScope: string;
  @ApiProperty({ enum: ['STONE_PRICE_COMPONENTS_ONLY'] })
  stonePricingSource: string;
}
export class ComponentBreakdownResponseDto {
  @ApiProperty({ enum: ['STONE', 'LABOUR', 'OTHER'] }) type: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: String, example: '100.00' }) amount: string;
}
export class PriceBreakdownResponseDto {
  @ApiProperty({ enum: PricingMode }) pricingMode: string;
  @ApiProperty({ type: String, nullable: true }) fixedSellingPrice:
    string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) metalRateId:
    string | null;
  @ApiProperty({ type: String, nullable: true }) metalRateAmount: string | null;
  @ApiProperty({ type: String, nullable: true }) metalRateBasisWeight:
    string | null;
  @ApiProperty({ enum: WeightUnit, nullable: true }) metalRateBasisUnit:
    string | null;
  @ApiProperty({ type: String, nullable: true }) metalValue: string | null;
  @ApiProperty({ type: String, nullable: true }) makingCharge: string | null;
  @ApiProperty({
    type: [ComponentBreakdownResponseDto],
    description:
      'Fixed components consumed by DYNAMIC pricing; STONE entries are the only supported stone pricing breakdown',
  })
  components: ComponentBreakdownResponseDto[];
}
export class PricingPreviewResponseDto extends OmitType(
  PricingConfigurationResponseDto,
  ['pricing', 'makingChargeScope', 'makingChargeVersion'] as const,
) {
  @ApiProperty({ enum: PricingMode, nullable: true }) pricingMode:
    string | null;
  @ApiProperty({ enum: ['AVAILABLE', 'INSPECTION_REQUIRED'] }) status: string;
  @ApiProperty({ enum: ['INR'] }) currency: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Authoritative selling price rounded by PricingService; null when inspection is required',
  })
  unitPrice: string | null;
  @ApiProperty({ type: PriceBreakdownResponseDto, nullable: true })
  breakdown: PriceBreakdownResponseDto | null;
  @ApiPropertyOptional({
    enum: [
      'PRICING_CONFIGURATION_UNAVAILABLE',
      'CURRENT_METAL_RATE_UNAVAILABLE',
    ],
  })
  reason?: string;
}
export class PriceComponentResponseDto extends PriceComponentDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) variantId: string;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}
export class DiamondResponseDto extends DiamondSpecificationDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) variantStoneId: string;
}
export class StoneResponseDto extends OmitType(StoneDto, [
  'diamond',
  'quantity',
] as const) {
  @ApiProperty({ type: 'integer', nullable: true }) quantity: number | null;
  @ApiProperty() isCatalogueStone: boolean;
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) variantId: string;
  @ApiProperty({ type: DiamondResponseDto, nullable: true })
  diamond: DiamondResponseDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
  @ApiProperty({ format: 'date-time' }) updatedAt: string;
}
export class ComponentPageResponseDto {
  @ApiProperty({ type: [PriceComponentResponseDto] })
  items: PriceComponentResponseDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}
export class StonePageResponseDto {
  @ApiProperty({ type: [StoneResponseDto] }) items: StoneResponseDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}
export class RemovedPricingRecordResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
}
