import {
  ApiProperty,
  ApiPropertyOptional,
  OmitType,
  PickType,
} from '@nestjs/swagger';
import {
  FulfilmentType,
  MetalCategory,
  MetalFamily,
  WeightUnit,
} from '../../generated/prisma/enums.js';

export class PublicCategoryResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
}
export class PublicCategoryDetailResponse extends PublicCategoryResponse {
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) parentId:
    string | null;
}
export class PublicJewelleryGroupResponse extends PublicCategoryResponse {
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: 'integer' }) displayOrder: number;
  @ApiProperty({ enum: MetalFamily, nullable: true }) metalFamily:
    string | null;
}
export class PublicMediaResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() mediaUrl: string;
  @ApiProperty() altText: string;
  @ApiProperty() displayOrder: number;
  @ApiProperty() isPrimary: boolean;
  @ApiPropertyOptional({ type: Number }) width?: number;
  @ApiPropertyOptional({ type: Number }) height?: number;
}
export class PublicPriceResponse {
  @ApiProperty({ enum: ['AVAILABLE', 'INSPECTION_REQUIRED'] }) status: string;
  @ApiProperty({ enum: ['INR'] }) currency: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Backend-calculated INR decimal; null when confirmation is required',
  })
  unitPrice: string | null;
  @ApiPropertyOptional() message?: string;
}
export class PublicAvailabilityResponse {
  @ApiProperty({ enum: ['IN_STOCK', 'OUT_OF_STOCK', 'MADE_TO_ORDER'] })
  status: string;
  @ApiProperty() availableQuantity: number;
  @ApiProperty() readyToShip: boolean;
  @ApiProperty({
    description: 'Fulfilment capability, not a capacity or delivery promise',
  })
  madeToOrder: boolean;
}
export class PublicSelectionResponse {
  @ApiProperty({ format: 'uuid' }) optionId: string;
  @ApiProperty({ format: 'uuid' }) optionValueId: string;
}
class PublicCatalogueStoneResponse {
  @ApiProperty() stoneType: string;
  @ApiProperty({ type: String }) totalStoneWeight: string;
}

export class PublicVariantResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() sku: string;
  @ApiProperty({ type: String }) netMetalWeight: string;
  @ApiProperty({ enum: WeightUnit }) weightUnit: string;
  @ApiProperty() isDefault: boolean;
  @ApiProperty({ type: [PublicSelectionResponse] })
  optionSelections: PublicSelectionResponse[];
  @ApiPropertyOptional({ type: PublicCatalogueStoneResponse })
  catalogueStone?: PublicCatalogueStoneResponse;
  @ApiProperty({ type: PublicPriceResponse }) price: PublicPriceResponse;
  @ApiProperty({ type: PublicAvailabilityResponse })
  availability: PublicAvailabilityResponse;
}
export class PublicOptionValueResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() value: string;
}
export class PublicOptionResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty({ type: [PublicOptionValueResponse] })
  values: PublicOptionValueResponse[];
}
export class PublicProductResponse {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
  @ApiProperty() slug: string;
  @ApiProperty() description: string;
  @ApiProperty({ enum: MetalCategory }) metalCategory: string;
  @ApiProperty({ enum: FulfilmentType }) fulfilmentType: string;
  @ApiProperty({ type: PublicCategoryResponse })
  category: PublicCategoryResponse;
  @ApiProperty({ type: [PublicJewelleryGroupResponse] })
  jewelleryGroups: PublicJewelleryGroupResponse[];
  @ApiProperty({ type: [PublicMediaResponse] }) media: PublicMediaResponse[];
  @ApiProperty({ type: [PublicVariantResponse] })
  variants: PublicVariantResponse[];
  @ApiProperty({ type: [PublicOptionResponse] })
  options: PublicOptionResponse[];
}
export class PublicProductPageResponse {
  @ApiProperty({ type: [PublicProductResponse] })
  items: PublicProductResponse[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
}

export class PublicCatalogueCardVariantResponse extends PickType(
  PublicVariantResponse,
  ['price', 'availability'] as const,
) {}

export class PublicCatalogueGroupReferenceResponse extends PickType(
  PublicJewelleryGroupResponse,
  ['id'] as const,
) {}

export class PublicCatalogueCardResponse extends PickType(
  PublicProductResponse,
  ['id', 'name', 'slug', 'metalCategory', 'category', 'media'] as const,
) {
  @ApiProperty({ type: [PublicCatalogueGroupReferenceResponse] })
  jewelleryGroups: PublicCatalogueGroupReferenceResponse[];
  @ApiProperty({ type: PublicCatalogueCardVariantResponse })
  variant: PublicCatalogueCardVariantResponse;
}

export class PublicCatalogueListingResponse extends OmitType(
  PublicProductPageResponse,
  ['items'] as const,
) {
  @ApiProperty({ type: [PublicCatalogueCardResponse] })
  items: PublicCatalogueCardResponse[];
  @ApiProperty({ type: [PublicCategoryDetailResponse] })
  categories: PublicCategoryDetailResponse[];
  @ApiProperty({ type: [PublicJewelleryGroupResponse] })
  groups: PublicJewelleryGroupResponse[];
}

export class PublicProductIdentityResponse extends OmitType(
  PublicProductResponse,
  ['variants', 'options'] as const,
) {}
export class PublicProductPurchaseResponse extends PickType(
  PublicProductResponse,
  ['id', 'fulfilmentType', 'variants', 'options'] as const,
) {}
