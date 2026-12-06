import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiConsumes,
  ApiBody,
  ApiBearerAuth,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiConflictResponse,
  ApiPayloadTooLargeResponse,
  ApiUnsupportedMediaTypeResponse,
  ApiServiceUnavailableResponse,
  ApiOkResponse,
  ApiCreatedResponse,
} from '@nestjs/swagger';
import {
  AdminProductResponse,
  AdminProductPageResponse,
  AdminProductDetailResponse,
  AdminCategoryResponse,
  AdminMediaResponse,
  AdminJewelleryGroupResponse,
} from './catalogue.response.js';
import { FileInterceptor } from '@nestjs/platform-express';
import { CatalogueService } from './catalogue.service.js';
import {
  CategoryDto,
  UpdateCategoryDto,
  ProductDto,
  UpdateProductDto,
  VariantDto,
  UpdateVariantDto,
  MediaDto,
  UpdateMediaDto,
  ListProductsDto,
  UploadMediaDto,
  JewelleryGroupDto,
  UpdateJewelleryGroupDto,
} from './catalogue.dto.js';
import {
  CatalogueMediaService,
  MAX_IMAGE_BYTES,
  type UploadedImage,
} from './catalogue-media.service.js';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { PERMISSIONS as P } from '../auth/rbac.constants.js';
import {
  CataloguePricing,
  CataloguePricingGuard,
} from './catalogue-pricing.guard.js';

@ApiTags('Admin catalogue')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  description: 'A live staff bearer session is required',
})
@ApiForbiddenResponse({
  description:
    'Approved staff role and required live catalogue/pricing grants are required',
})
@ApiBadRequestResponse({
  description: 'Invalid DTO, UUID or unsupported fields',
})
@ApiNotFoundResponse({
  description: 'Resource is missing or outside the requested product',
})
@ApiConflictResponse({
  description:
    'Duplicate slug/SKU/order or invalid catalogue state. SKU and product slug conflicts include fieldErrors keyed by sku or slug.',
})
@Controller('admin/catalogue')
@UseGuards(AdminAuthGuard, PermissionGuard, CataloguePricingGuard)
export class CatalogueController {
  constructor(
    private readonly catalogue: CatalogueService,
    private readonly media: CatalogueMediaService,
  ) {}
  @Get('products')
  @ApiOkResponse({ type: AdminProductPageResponse })
  @ApiOperation({ summary: 'listProducts' })
  @RequirePermissions(P.CATALOGUE_READ)
  listProducts(@Query() query: ListProductsDto) {
    return this.catalogue.listProducts(query);
  }
  @Get('products/:id')
  @ApiOkResponse({ type: AdminProductDetailResponse })
  @ApiOperation({
    summary: 'getProduct',
    description:
      'Pricing configuration is included only for SUPER_ADMIN or ADMIN with pricing.read on that role.',
  })
  @RequirePermissions(P.CATALOGUE_READ)
  getProduct(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.getProduct(id, actor);
  }
  @Post('products')
  @ApiCreatedResponse({ type: AdminProductDetailResponse })
  @ApiOperation({
    summary: 'createProduct',
    description:
      'Requires SUPER_ADMIN or ADMIN with pricing.update in addition to catalogue.create, because initial pricing and making charges are mandatory. Optional initialVariant.initialQuantity also requires inventory.read and inventory.adjust; stock and its movement history are saved atomically with the product.',
  })
  @RequirePermissions(P.CATALOGUE_CREATE)
  @CataloguePricing('create')
  createProduct(
    @Body() input: ProductDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.createProduct(input, actor);
  }
  @Patch('products/:id')
  @ApiOkResponse({ type: AdminProductResponse })
  @ApiOperation({
    summary: 'updateProduct',
    description:
      'Changing metalCategory also requires SUPER_ADMIN or ADMIN with pricing.update. Other supported content fields retain catalogue permissions. Nested pricing updates use the Admin Pricing APIs.',
  })
  @RequirePermissions(P.CATALOGUE_UPDATE)
  @CataloguePricing('update')
  async updateProduct(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateProductDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.updateProduct(id, input, actor);
  }
  @Post('products/:id/archive')
  @ApiCreatedResponse({ type: AdminProductResponse })
  @ApiOperation({ summary: 'archiveProduct' })
  @RequirePermissions(P.CATALOGUE_ARCHIVE)
  async archiveProduct(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.archiveProduct(id, actor);
  }
  @Get('jewellery-groups')
  @ApiOkResponse({ type: [AdminJewelleryGroupResponse] })
  @RequirePermissions(P.CATALOGUE_READ)
  listJewelleryGroups() {
    return this.catalogue.listJewelleryGroups();
  }
  @Post('jewellery-groups')
  @ApiCreatedResponse({ type: AdminJewelleryGroupResponse })
  @RequirePermissions(P.CATALOGUE_CREATE)
  createJewelleryGroup(
    @Body() input: JewelleryGroupDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveJewelleryGroup(undefined, input, actor);
  }
  @Patch('jewellery-groups/:id')
  @ApiOkResponse({ type: AdminJewelleryGroupResponse })
  @RequirePermissions(P.CATALOGUE_UPDATE)
  updateJewelleryGroup(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateJewelleryGroupDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveJewelleryGroup(id, input, actor);
  }
  @Get('categories')
  @ApiOkResponse({ type: [AdminCategoryResponse] })
  @ApiOperation({ summary: 'listCategories' })
  @RequirePermissions(P.CATALOGUE_READ)
  listCategories() {
    return this.catalogue.listCategories();
  }
  @Get('categories/:id')
  @ApiOkResponse({ type: AdminCategoryResponse })
  @ApiOperation({ summary: 'getCategory' })
  @RequirePermissions(P.CATALOGUE_READ)
  getCategory(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.catalogue.getCategory(id);
  }
  @Post('categories')
  @ApiCreatedResponse({ type: AdminCategoryResponse })
  @ApiOperation({ summary: 'createCategory' })
  @RequirePermissions(P.CATALOGUE_CREATE)
  createCategory(
    @Body() input: CategoryDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveCategory(undefined, input, actor);
  }
  @Patch('categories/:id')
  @ApiOkResponse({ type: AdminCategoryResponse })
  @ApiOperation({ summary: 'updateCategory' })
  @RequirePermissions(P.CATALOGUE_UPDATE)
  updateCategory(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateCategoryDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveCategory(id, input, actor);
  }
  @Get('products/:productId/variants')
  @ApiOperation({
    summary: 'listVariants',
    description:
      'Pricing configuration is included only for SUPER_ADMIN or ADMIN with pricing.read on that role.',
  })
  @RequirePermissions(P.CATALOGUE_READ)
  listVariants(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.listVariants(productId, actor);
  }
  @Post('products/:productId/variants')
  @ApiOperation({
    summary: 'createVariant',
    description:
      'Requires SUPER_ADMIN or ADMIN with pricing.update in addition to catalogue.update, because variant pricing is mandatory. Optional initialQuantity also requires inventory.read and inventory.adjust; stock and its movement history are saved atomically with the variant.',
  })
  @RequirePermissions(P.CATALOGUE_UPDATE)
  @CataloguePricing('create')
  createVariant(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() input: VariantDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveVariant(productId, undefined, input, actor);
  }
  @Patch('products/:productId/variants/:id')
  @ApiOperation({
    summary: 'updateVariant',
    description:
      'Changing netMetalWeight or weightUnit also requires SUPER_ADMIN or ADMIN with pricing.update. SKU, active/default flags and option selections retain catalogue permissions. Nested pricing updates use the Admin Pricing APIs.',
  })
  @RequirePermissions(P.CATALOGUE_UPDATE)
  @CataloguePricing('update')
  async updateVariant(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateVariantDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveVariant(productId, id, input, actor);
  }
  @Get('products/:productId/media')
  @ApiOkResponse({ type: [AdminMediaResponse] })
  @ApiOperation({ summary: 'listMedia' })
  @RequirePermissions(P.CATALOGUE_READ)
  listMedia(@Param('productId', new ParseUUIDPipe()) productId: string) {
    return this.catalogue.listMedia(productId);
  }
  @Post('products/:productId/media')
  @ApiOperation({ summary: 'createMedia' })
  @RequirePermissions(P.CATALOGUE_MEDIA_MANAGE)
  createMedia(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() input: MediaDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.media.register(productId, input, actor);
  }
  @Post('products/:productId/media/upload')
  @ApiCreatedResponse({ type: AdminMediaResponse })
  @ApiPayloadTooLargeResponse({ description: 'Image exceeds 5 MiB' })
  @ApiUnsupportedMediaTypeResponse({
    description: 'Image MIME or decoded content is invalid; use JPEG/PNG/WebP',
  })
  @ApiServiceUnavailableResponse({
    description: 'Image storage is unavailable',
  })
  @ApiOperation({
    summary: 'Upload validated product image bytes and metadata atomically',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'altText', 'displayOrder'],
      properties: {
        file: { type: 'string', format: 'binary' },
        altText: { type: 'string', maxLength: 500 },
        displayOrder: { type: 'integer', minimum: 0 },
        isPrimary: { type: 'boolean' },
      },
    },
  })
  @RequirePermissions(P.CATALOGUE_MEDIA_MANAGE)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_IMAGE_BYTES,
        files: 1,
        fields: 3,
        fieldSize: 2048,
        parts: 4,
      },
    }),
  )
  uploadMedia(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Body() input: UploadMediaDto,
    @UploadedFile() file: UploadedImage | undefined,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.media.upload(productId, input, file, actor);
  }
  @Post('media/reconcile')
  @RequirePermissions(P.CATALOGUE_MEDIA_MANAGE)
  @ApiOperation({
    summary: 'Remove unreferenced stored images older than 24 hours',
  })
  reconcileMedia(@CurrentUser() actor: AuthenticatedPrincipal) {
    return this.media.reconcileOrphans(actor);
  }
  @Patch('products/:productId/media/:id')
  @ApiOperation({ summary: 'updateMedia' })
  @RequirePermissions(P.CATALOGUE_MEDIA_MANAGE)
  updateMedia(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateMediaDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.catalogue.saveMedia(productId, id, input, actor);
  }
  @Delete('products/:productId/media/:id')
  @ApiOperation({ summary: 'removeMedia' })
  @RequirePermissions(P.CATALOGUE_MEDIA_MANAGE)
  removeMedia(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
  ) {
    return this.media.remove(productId, id, actor);
  }
}
