import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../auth/auth.decorators.js';
import { AdminAuthGuard, PermissionGuard } from '../auth/auth.guards.js';
import {
  requestContext,
  type AuthenticatedPrincipal,
} from '../auth/auth.types.js';
import { PERMISSIONS as P } from '../auth/rbac.constants.js';
import {
  UpdateMakingChargeDto,
  ConfigurePricingDto,
  ListPricingItemsDto,
  PriceComponentDto,
  StoneDto,
  UpdatePriceComponentDto,
  UpdateStoneDto,
} from './admin-pricing.dto.js';
import { AdminPricingGuard } from './admin-pricing.guard.js';
import { AdminPricingService } from './admin-pricing.service.js';
import {
  ComponentPageResponseDto,
  MakingChargeResponseDto,
  PriceComponentResponseDto,
  PricingConfigurationResponseDto,
  PricingPreviewResponseDto,
  RemovedPricingRecordResponseDto,
  StonePageResponseDto,
  StoneResponseDto,
} from './admin-pricing.response.js';

@ApiTags('Admin pricing configuration')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Admin authentication required' })
@ApiForbiddenResponse({
  description:
    'SUPER_ADMIN or ADMIN and the required pricing permission are required',
})
@ApiBadRequestResponse({
  description: 'Invalid UUID, enum, decimal string or configuration',
})
@ApiNotFoundResponse({
  description:
    'Resource missing or does not belong to the specified product/variant',
})
@ApiConflictResponse({
  description:
    'Duplicate component/certificate, archived product or concurrent configuration conflict',
})
@Controller('admin/pricing/products/:productId/variants/:variantId')
@UseGuards(AdminAuthGuard, AdminPricingGuard, PermissionGuard)
export class AdminPricingController {
  constructor(private readonly pricing: AdminPricingService) {}

  @Get()
  @RequirePermissions(P.PRICING_READ)
  @ApiOperation({
    summary: 'Inspect variant pricing and its product-wide making-charge rule',
  })
  @ApiOkResponse({
    type: PricingConfigurationResponseDto,
    description:
      'Product/variant IDs, metal category, net metal weight/unit, pricing row and product-wide making-charge rule; stone pricing uses STONE components only',
  })
  get(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
  ) {
    return this.pricing.get(productId, variantId);
  }

  @Put()
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({
    summary: 'Configure FIXED or DYNAMIC pricing atomically',
    description:
      'Optional makingChargeRule affects ALL product variants and requires expectedMakingChargeVersion from configuration GET; a stale token returns 409 MAKING_CHARGE_CONFLICT. Optional components replaces the full component set. Omitted nested configurations are retained. Missing current metal rates can yield INSPECTION_REQUIRED at preview.',
  })
  @ApiOkResponse({
    type: PricingConfigurationResponseDto,
    description: 'Updated pricing configuration',
  })
  configure(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Body() input: ConfigurePricingDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.configure(
      productId,
      variantId,
      input,
      actor,
      requestContext(request),
    );
  }

  @Get('preview')
  @RequirePermissions(P.PRICING_READ)
  @ApiOperation({
    summary: 'Read-only authoritative PricingService result',
    description:
      'Returns status, currency, unitPrice and breakdown with rate ID/amount/basis, metal value, making charge and fixed components. INSPECTION_REQUIRED returns null unitPrice/breakdown and the engine reason. Stone/diamond metadata is not priced; STONE components contribute only in DYNAMIC mode.',
  })
  @ApiOkResponse({
    type: PricingPreviewResponseDto,
    description:
      'Variant metadata plus authoritative AVAILABLE or INSPECTION_REQUIRED result; no writes or checkout side effects',
  })
  preview(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
  ) {
    return this.pricing.preview(productId, variantId);
  }

  @Get('making-charges')
  @RequirePermissions(P.PRICING_READ)
  @ApiOperation({ summary: 'Read the product-wide making-charge rule' })
  @ApiOkResponse({
    type: MakingChargeResponseDto,
    description: 'Existing ProductMakingChargeRule',
  })
  makingCharges(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
  ) {
    return this.pricing.makingCharges(productId, variantId);
  }

  @Put('making-charges')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({
    summary: 'Upsert the product-wide making-charge rule',
    description:
      'Affects ALL variants of this product; requires expectedMakingChargeVersion from configuration GET. A stale token returns 409 MAKING_CHARGE_CONFLICT; refresh configuration and review before retrying.',
  })
  @ApiOkResponse({
    type: MakingChargeResponseDto,
    description: 'Saved ProductMakingChargeRule',
  })
  saveMakingCharges(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Body() input: UpdateMakingChargeDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.saveMakingCharges(
      productId,
      variantId,
      input,
      actor,
      requestContext(request),
    );
  }

  @Get('components')
  @RequirePermissions(P.PRICING_READ)
  @ApiOperation({ summary: 'List fixed components (page/limit)' })
  @ApiOkResponse({
    type: ComponentPageResponseDto,
    description: '{ items, total, page, limit }; decimal amounts are strings',
  })
  components(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Query() query: ListPricingItemsDto,
  ) {
    return this.pricing.components(productId, variantId, query);
  }

  @Post('components')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({ summary: 'Add a STONE, LABOUR or OTHER fixed component' })
  @ApiCreatedResponse({
    type: PriceComponentResponseDto,
    description: 'Created VariantPriceComponent',
  })
  addComponent(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Body() input: PriceComponentDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.saveComponent(
      productId,
      variantId,
      undefined,
      input,
      actor,
      requestContext(request),
    );
  }

  @Patch('components/:componentId')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({ summary: 'Update a scoped fixed component' })
  @ApiOkResponse({
    type: PriceComponentResponseDto,
    description: 'Updated VariantPriceComponent',
  })
  updateComponent(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Param('componentId', new ParseUUIDPipe()) id: string,
    @Body() input: UpdatePriceComponentDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.saveComponent(
      productId,
      variantId,
      id,
      input,
      actor,
      requestContext(request),
    );
  }

  @Delete('components/:componentId')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({ summary: 'Remove a scoped fixed component' })
  @ApiOkResponse({
    type: RemovedPricingRecordResponseDto,
    description: 'Removed record ID',
  })
  removeComponent(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Param('componentId', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.removeComponent(
      productId,
      variantId,
      id,
      actor,
      requestContext(request),
    );
  }

  @Get('stones')
  @RequirePermissions(P.PRICING_READ)
  @ApiOperation({
    summary: 'List stone and diamond metadata (page/limit)',
    description:
      'Metadata does not change selling price. Use a STONE component for a supported fixed stone charge.',
  })
  @ApiOkResponse({
    type: StonePageResponseDto,
    description:
      '{ items, total, page, limit }; items include existing diamond specification or null',
  })
  stones(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Query() query: ListPricingItemsDto,
  ) {
    return this.pricing.stones(productId, variantId, query);
  }

  @Post('stones')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({
    summary: 'Add stone metadata with optional diamond specification',
  })
  @ApiCreatedResponse({
    type: StoneResponseDto,
    description: 'Created VariantStone including diamond metadata',
  })
  addStone(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Body() input: StoneDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.saveStone(
      productId,
      variantId,
      undefined,
      input,
      actor,
      requestContext(request),
    );
  }

  @Patch('stones/:stoneId')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({
    summary: 'Update stone metadata; replace or remove diamond specification',
  })
  @ApiOkResponse({
    type: StoneResponseDto,
    description: 'Updated VariantStone including diamond metadata',
  })
  updateStone(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Param('stoneId', new ParseUUIDPipe()) id: string,
    @Body() input: UpdateStoneDto,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.saveStone(
      productId,
      variantId,
      id,
      input,
      actor,
      requestContext(request),
    );
  }

  @Delete('stones/:stoneId')
  @RequirePermissions(P.PRICING_UPDATE)
  @ApiOperation({
    summary: 'Remove stone metadata and its diamond specification',
  })
  @ApiOkResponse({
    type: RemovedPricingRecordResponseDto,
    description:
      'Removed record ID; net metal weight and components are unchanged',
  })
  removeStone(
    @Param('productId', new ParseUUIDPipe()) productId: string,
    @Param('variantId', new ParseUUIDPipe()) variantId: string,
    @Param('stoneId', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthenticatedPrincipal,
    @Req() request: Request,
  ) {
    return this.pricing.removeStone(
      productId,
      variantId,
      id,
      actor,
      requestContext(request),
    );
  }
}
