import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  MetalCategory,
  MetalFamily,
  FulfilmentType,
  ProductStatus,
  CategoryStatus,
  WeightUnit,
  PricingMode,
  MakingChargeMethod,
  MediaStorageProvider,
  MediaProcessingStatus,
  CloudinaryDeliveryType,
} from '../../generated/prisma/enums.js';

class CatalogueRecordResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: string;
}
export class AdminCategoryResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) parentId!:
    string | null;
  @ApiProperty({ enum: CategoryStatus }) status!: string;
}
export class AdminJewelleryGroupResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ enum: CategoryStatus }) status!: string;
  @ApiProperty({ type: 'integer' }) displayOrder!: number;
  @ApiProperty({ enum: MetalFamily, nullable: true }) metalFamily!:
    string | null;
}
export class AdminProductResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String, format: 'uuid' }) categoryId!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ type: String }) description!: string;
  @ApiProperty({ enum: MetalCategory }) metalCategory!: string;
  @ApiProperty({ enum: FulfilmentType }) fulfilmentType!: string;
  @ApiProperty({ enum: ProductStatus }) status!: string;
  @ApiProperty({ type: [AdminJewelleryGroupResponse] })
  jewelleryGroups!: AdminJewelleryGroupResponse[];
}
export class AdminProductPageResponse {
  @ApiProperty({ type: [AdminProductResponse] }) items!: AdminProductResponse[];
  @ApiProperty({ type: 'integer' }) total!: number;
  @ApiProperty({ type: 'integer' }) page!: number;
  @ApiProperty({ type: 'integer' }) limit!: number;
}
export class AdminMediaResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String }) mediaUrl!: string;
  @ApiProperty({ enum: ['IMAGE', 'VIDEO'] }) mediaType!: string;
  @ApiProperty({ type: String }) altText!: string;
  @ApiProperty({ type: 'integer' }) displayOrder!: number;
  @ApiProperty({ type: Boolean }) isPrimary!: boolean;
  @ApiProperty({ enum: MediaStorageProvider }) storageProvider!: string;
  @ApiProperty({ type: String, nullable: true }) cloudinaryPublicId!:
    string | null;
  @ApiProperty({ type: String, nullable: true }) cloudinaryAssetId!:
    string | null;
  @ApiProperty({ type: 'integer', nullable: true }) version!: number | null;
  @ApiProperty({ enum: CloudinaryDeliveryType, nullable: true }) deliveryType!:
    string | null;
  @ApiProperty({ type: 'integer', nullable: true }) width!: number | null;
  @ApiProperty({ type: 'integer', nullable: true }) height!: number | null;
  @ApiProperty({ type: String, nullable: true }) format!: string | null;
  @ApiProperty({ type: 'integer', nullable: true }) byteSize!: number | null;
  @ApiProperty({ enum: MediaProcessingStatus }) processingStatus!: string;
}
class AdminVariantPricingResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String, format: 'uuid' }) variantId!: string;
  @ApiProperty({ enum: PricingMode }) pricingMode!: string;
  @ApiProperty({ type: String }) currencyCode!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Decimal serialized as a string',
  })
  fixedSellingPrice!: string | null;
}
class AdminMakingChargeResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ enum: MakingChargeMethod }) method!: string;
  @ApiProperty({ type: String }) chargeValue!: string;
  @ApiProperty({ type: String }) currencyCode!: string;
}
class AdminOptionSelectionResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) variantId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) optionId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) optionValueId!: string;
}
class AdminVariantInventoryResponse {
  @ApiProperty({ type: 'integer' }) quantityOnHand!: number;
  @ApiProperty({ type: 'integer' }) quantityReserved!: number;
}
class CatalogueStoneResponse {
  @ApiProperty() stoneType!: string;
  @ApiProperty({ type: String, nullable: true }) totalStoneWeight!:
    string | null;
}

class AdminCatalogueVariantResponse extends CatalogueRecordResponse {
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String }) sku!: string;
  @ApiProperty({ type: String }) netMetalWeight!: string;
  @ApiProperty({ enum: WeightUnit }) weightUnit!: string;
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
  @ApiProperty({ type: Boolean }) isActive!: boolean;
  @ApiProperty({ type: [AdminOptionSelectionResponse] })
  optionSelections!: AdminOptionSelectionResponse[];
  @ApiProperty({ type: [CatalogueStoneResponse] })
  stones!: CatalogueStoneResponse[];
  @ApiProperty({ type: AdminVariantInventoryResponse, nullable: true })
  inventory!: AdminVariantInventoryResponse | null;
  @ApiPropertyOptional({
    type: AdminVariantPricingResponse,
    nullable: true,
    description: 'Included only with an approved own-role pricing.read grant',
  })
  pricing?: AdminVariantPricingResponse | null;
}
class AdminOptionValueResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) optionId!: string;
  @ApiProperty({ type: String }) value!: string;
}
class AdminOptionResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: [AdminOptionValueResponse] })
  values!: AdminOptionValueResponse[];
}
export class AdminProductDetailResponse extends AdminProductResponse {
  @ApiProperty({ type: AdminCategoryResponse })
  category!: AdminCategoryResponse;
  @ApiProperty({ type: [AdminCatalogueVariantResponse] })
  variants!: AdminCatalogueVariantResponse[];
  @ApiProperty({ type: [AdminMediaResponse] }) media!: AdminMediaResponse[];
  @ApiProperty({ type: [AdminOptionResponse] }) options!: AdminOptionResponse[];
  @ApiPropertyOptional({
    type: AdminMakingChargeResponse,
    nullable: true,
    description: 'Included only with an approved own-role pricing.read grant',
  })
  makingChargeRule?: AdminMakingChargeResponse | null;
}
