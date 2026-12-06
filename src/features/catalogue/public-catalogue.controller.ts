import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  Req,
  Res,
} from '@nestjs/common';
import { Query } from '@nestjs/common';
import {
  ApiOperation,
  ApiTags,
  ApiNotFoundResponse,
  ApiBadRequestResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { PublicProductsDto } from './public-catalogue.dto.js';
import { PublicCatalogueService } from './public-catalogue.service.js';
import { CatalogueMediaService } from './catalogue-media.service.js';
import { catalogueMark } from './catalogue-timing.js';
import { AccessGuardService } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import {
  PublicProductResponse,
  PublicCatalogueListingResponse,
  PublicProductIdentityResponse,
  PublicProductPurchaseResponse,
  PublicProductPageResponse,
  PublicCategoryDetailResponse,
  PublicJewelleryGroupResponse,
} from './public-catalogue.response.js';

// Match Next Image's responsive candidates. Local derivatives accept only these widths.
const localImageWidths = new Set([
  32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840,
]);

@ApiTags('Public catalogue')
@ApiBadRequestResponse({ description: 'Invalid pagination, filter or sort' })
@Controller('catalogue')
export class PublicCatalogueController {
  constructor(private readonly catalogue: PublicCatalogueService) {}
  @Get('listing')
  @ApiOkResponse({ type: PublicCatalogueListingResponse })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Browse published cards and their filter options' })
  async listing(@Query() query: PublicProductsDto) {
    const listing = await this.catalogue.listing(query);
    catalogueMark('handlerDone', performance.now());
    return listing;
  }

  @Get('products')
  @ApiOkResponse({ type: PublicProductPageResponse })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'List published products with safe backend-calculated variant prices',
    description:
      'ACTIVE products in ACTIVE categories with an active default variant only. Out-of-stock and unpriced variants remain explicit; internal pricing configuration is never returned.',
  })
  async list(@Query() query: PublicProductsDto) {
    const page = await this.catalogue.list(query);
    catalogueMark('handlerDone', performance.now());
    return page;
  }
  @Get('products/:slug')
  @ApiOkResponse({ type: PublicProductResponse })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Inspect a published product by slug' })
  @ApiNotFoundResponse({
    description: 'Missing, draft, archived or otherwise ineligible product',
  })
  async detail(@Param('slug') slug: string) {
    const product = await this.catalogue.detail(slug);
    catalogueMark('handlerDone', performance.now());
    return product;
  }
  @Get('products/:slug/identity')
  @ApiOkResponse({ type: PublicProductIdentityResponse })
  @ApiNotFoundResponse({ description: 'Missing or ineligible product' })
  @Header('Cache-Control', 'no-store')
  async identity(@Param('slug') slug: string) {
    const identity = await this.catalogue.identity(slug);
    catalogueMark('handlerDone', performance.now());
    return identity;
  }
  @Get('products/:slug/purchase')
  @ApiOkResponse({ type: PublicProductPurchaseResponse })
  @ApiNotFoundResponse({ description: 'Missing or ineligible product' })
  @Header('Cache-Control', 'no-store')
  async purchase(@Param('slug') slug: string) {
    const purchase = await this.catalogue.purchase(slug);
    catalogueMark('handlerDone', performance.now());
    return purchase;
  }
  @Get('jewellery-groups')
  @ApiOkResponse({ type: [PublicJewelleryGroupResponse] })
  @ApiOperation({ summary: 'List active jewellery groups' })
  jewelleryGroups() {
    return this.catalogue.jewelleryGroups();
  }
  @Get('categories')
  @ApiOkResponse({ type: [PublicCategoryDetailResponse] })
  @ApiOperation({ summary: 'List active category public fields' })
  categories() {
    return this.catalogue.categories();
  }
}

@ApiTags('Catalogue images')
@Controller('media')
export class CatalogueImageController {
  constructor(
    private readonly media: CatalogueMediaService,
    private readonly access: AccessGuardService,
  ) {}
  @Get(':filename')
  @ApiOperation({
    summary:
      'Read stored image bytes; private product previews require staff catalogue.read',
  })
  async image(
    @Param('filename') filename: string,
    @Query('width') width: string | undefined,
    @Req() request: AuthenticatedRequest,
    @Res() response: Response,
  ) {
    const staff = request.headers.authorization
      ? await this.access.authenticate(request, 'ADMIN')
      : undefined;
    const size = width === undefined ? undefined : Number(width);
    if (
      size !== undefined &&
      (typeof width !== 'string' ||
        !/^[1-9]\d{0,3}$/.test(width) ||
        !localImageWidths.has(size))
    )
      throw new BadRequestException('Invalid image width');
    const image = await this.media.read(
      filename,
      staff,
      size === undefined
        ? undefined
        : {
            width: size,
            webp: Boolean(request.accepts('image/webp')),
          },
    );
    if (size !== undefined) response.vary('Accept');
    response.set({
      'Content-Type': image.mime,
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    response.send(image.buffer);
  }
}
