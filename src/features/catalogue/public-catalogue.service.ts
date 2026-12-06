import { publicMedia } from './public-media.js';
import { discoveryFilters } from './catalogue-filters.js';
import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import { publicPrice } from '../pricing/public-price.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { catalogueStoneSelect } from './catalogue-options.js';
import {
  PricingService,
  productPriceInputSelect,
  variantPriceInputSelect,
  type VariantPriceResult,
} from '../pricing/pricing.service.js';
import { ImageStorage } from './image-storage.service.js';
import type { PublicProductsDto } from './public-catalogue.dto.js';
import { CloudinaryImageStorage } from './cloudinary-image-storage.service.js';
import { catalogueMark, catalogueStage } from './catalogue-timing.js';
import { readCatalogueListing } from './catalogue-listing.js';

const eligibility = {
  status: 'ACTIVE',
  category: { status: 'ACTIVE' },
  variants: { some: { isActive: true, isDefault: true } },
} satisfies Prisma.ProductWhereInput;
const identitySelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  metalCategory: true,
  fulfilmentType: true,
  category: { select: { id: true, name: true, slug: true } },
  jewelleryGroups: {
    where: { status: 'ACTIVE' },
    orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      displayOrder: true,
      metalFamily: true,
    },
  },
  media: {
    where: { mediaType: 'IMAGE' },
    orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      mediaType: true,
      mediaUrl: true,
      altText: true,
      displayOrder: true,
      isPrimary: true,
      productId: true,
      storageProvider: true,
      cloudinaryPublicId: true,
      cloudinaryAssetId: true,
      version: true,
      deliveryType: true,
      width: true,
      height: true,
      format: true,
      byteSize: true,
      processingStatus: true,
    },
  },
} satisfies Prisma.ProductSelect;
const purchaseSelect = {
  id: true,
  fulfilmentType: true,
  ...productPriceInputSelect,
  options: {
    orderBy: { id: 'asc' },
    select: {
      id: true,
      name: true,
      values: { orderBy: { id: 'asc' }, select: { id: true, value: true } },
    },
  },
  variants: {
    where: { isActive: true },
    orderBy: [{ isDefault: 'desc' }, { id: 'asc' }],
    select: {
      ...variantPriceInputSelect,
      id: true,
      sku: true,
      isDefault: true,
      optionSelections: { select: { optionId: true, optionValueId: true } },
      stones: catalogueStoneSelect,
      inventory: { select: { quantityOnHand: true, quantityReserved: true } },
    },
  },
} satisfies Prisma.ProductSelect;
const select = {
  ...identitySelect,
  ...purchaseSelect,
} satisfies Prisma.ProductSelect;
type IdentityRecord = Prisma.ProductGetPayload<{
  select: typeof identitySelect;
}>;
type PurchaseRecord = Prisma.ProductGetPayload<{
  select: typeof purchaseSelect;
}>;
type PublicRecord = IdentityRecord & PurchaseRecord;

function publicAvailability(
  fulfilmentType: PurchaseRecord['fulfilmentType'],
  inventory: PurchaseRecord['variants'][number]['inventory'],
) {
  const quantity = Math.max(
    0,
    (inventory?.quantityOnHand ?? 0) - (inventory?.quantityReserved ?? 0),
  );
  const madeToOrder = fulfilmentType !== 'READY_TO_SHIP';
  const readyToShip = fulfilmentType !== 'MADE_TO_ORDER' && quantity > 0;
  return {
    status: readyToShip
      ? ('IN_STOCK' as const)
      : madeToOrder
        ? ('MADE_TO_ORDER' as const)
        : ('OUT_OF_STOCK' as const),
    availableQuantity: fulfilmentType === 'MADE_TO_ORDER' ? 0 : quantity,
    readyToShip,
    madeToOrder,
  };
}

@Injectable()
export class PublicCatalogueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly storage: ImageStorage,
    @Optional() private readonly cloud?: CloudinaryImageStorage,
  ) {}

  jewelleryGroups() {
    return this.prisma.jewelleryGroup.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        displayOrder: true,
        metalFamily: true,
      },
    });
  }
  categories() {
    return this.prisma.category.findMany({
      where: { status: 'ACTIVE' },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        parentId: true,
      },
    });
  }
  private snapshot<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    return catalogueStage('transaction', () => {
      const started = performance.now();
      return this.prisma.$transaction(
        async (tx) => {
          catalogueMark('transactionReady', performance.now() - started);
          return work(tx);
        },
        { isolationLevel: 'RepeatableRead', timeout: 15000 },
      );
    });
  }
  async listing(query: PublicProductsDto) {
    const [{ items, total, categories, groups }] = await catalogueStage(
      'productAndRelations',
      () => readCatalogueListing(this.prisma, query),
    );
    const cards = await Promise.all(
      items.map(async (item) => {
        const rate = item.rate && {
          ...item.rate,
          rateAmount: new Prisma.Decimal(item.rate.rateAmount),
          basisWeight: new Prisma.Decimal(item.rate.basisWeight),
        };
        const price = this.pricing.priceFromInputs(
          {
            netMetalWeight: new Prisma.Decimal(item.variant.netMetalWeight),
            weightUnit: item.variant.weightUnit,
            pricing: item.pricing && {
              pricingMode: item.pricing.pricingMode,
              fixedSellingPrice:
                item.pricing.fixedSellingPrice === null
                  ? null
                  : new Prisma.Decimal(item.pricing.fixedSellingPrice),
            },
            product: {
              metalCategory: item.metalCategory,
              makingChargeRule: item.makingCharge && {
                method: item.makingCharge.method,
                chargeValue: new Prisma.Decimal(item.makingCharge.chargeValue),
              },
            },
            priceComponents: item.components.map((component) => ({
              ...component,
              amount: new Prisma.Decimal(component.amount),
            })),
          },
          rate,
        );
        return {
          id: item.id,
          name: item.name,
          slug: item.slug,
          metalCategory: item.metalCategory,
          category: item.category,
          jewelleryGroups: item.jewelleryGroups,
          media: await catalogueStage('media', () =>
            publicMedia(item.media, item.id, this.storage, this.cloud),
          ),
          variant: {
            price: publicPrice(price),
            availability: publicAvailability(
              item.fulfilmentType,
              item.inventory,
            ),
          },
        };
      }),
    );
    return {
      items: cards,
      total,
      page: query.page,
      limit: query.limit,
      categories,
      groups,
    };
  }

  async list(query: PublicProductsDto) {
    const { records, total, page, limit, prices } = await this.snapshot(
      async (tx) => {
        const {
          page,
          limit,
          search,
          sort,
          jewelleryGroupId,
          metalFamily,
          ...filters
        } = query;
        const where: Prisma.ProductWhereInput = {
          ...filters,
          ...eligibility,
          AND: discoveryFilters({ jewelleryGroupId, metalFamily }),
          ...(search
            ? {
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { slug: { contains: search, mode: 'insensitive' } },
                  {
                    variants: {
                      some: {
                        isActive: true,
                        sku: { contains: search, mode: 'insensitive' },
                      },
                    },
                  },
                ],
              }
            : {}),
        };
        const orderBy: Prisma.ProductOrderByWithRelationInput[] =
          sort === 'name_asc'
            ? [{ name: 'asc' }, { id: 'asc' }]
            : sort === 'name_desc'
              ? [{ name: 'desc' }, { id: 'asc' }]
              : [{ createdAt: 'desc' }, { id: 'asc' }];
        const records = await catalogueStage('productAndRelations', () =>
          tx.product.findMany({
            where,
            select,
            skip: (page - 1) * limit,
            take: limit,
            orderBy,
          }),
        );
        const total = await catalogueStage('exactCount', () =>
          tx.product.count({ where }),
        );
        const prices = await this.prices(tx, records);
        return { records, total, page, limit, prices };
      },
    );
    const items = [];
    for (const record of records)
      items.push(await this.project(record, prices));
    return { items, total, page, limit };
  }
  async detail(slug: string) {
    const { product, prices } = await this.snapshot(async (tx) => {
      const product = await catalogueStage('productAndRelations', () =>
        tx.product.findFirst({
          where: { ...eligibility, slug },
          select,
        }),
      );
      if (!product) throw new NotFoundException('Product not found');
      return { product, prices: await this.prices(tx, [product]) };
    });
    return this.project(product, prices);
  }
  async identity(slug: string) {
    const product = await this.snapshot(async (tx) => {
      const identity = await catalogueStage('productAndRelations', () =>
        tx.product.findFirst({
          where: { ...eligibility, slug },
          select: identitySelect,
        }),
      );
      if (!identity) throw new NotFoundException('Product not found');
      return identity;
    });
    return this.projectMedia(product);
  }

  purchase(slug: string) {
    return this.snapshot(async (tx) => {
      const product = await catalogueStage('productAndRelations', () =>
        tx.product.findFirst({
          where: { ...eligibility, slug },
          select: purchaseSelect,
        }),
      );
      if (!product) throw new NotFoundException('Product not found');
      const prices = await this.prices(tx, [product]);
      return {
        id: product.id,
        fulfilmentType: product.fulfilmentType,
        options: product.options,
        variants: this.projectVariants(product, prices),
      };
    });
  }

  private prices(tx: Prisma.TransactionClient, products: PurchaseRecord[]) {
    return catalogueStage('pricing', () =>
      this.pricing.calculateProjectedVariantPrices(
        tx,
        products.flatMap((product) =>
          product.variants.map((variant) => ({ ...variant, product })),
        ),
      ),
    );
  }

  private projectVariants(
    product: PurchaseRecord,
    prices: ReadonlyMap<string, VariantPriceResult>,
  ) {
    const variants = [];
    for (const variant of product.variants) {
      const started = performance.now();
      const stone = variant.stones?.[0];
      variants.push({
        id: variant.id,
        sku: variant.sku,
        netMetalWeight: variant.netMetalWeight.toString(),
        weightUnit: variant.weightUnit,
        isDefault: variant.isDefault,
        optionSelections: variant.optionSelections,
        ...(stone?.totalStoneWeight
          ? {
              catalogueStone: {
                stoneType: stone.stoneType,
                totalStoneWeight: stone.totalStoneWeight.toString(),
              },
            }
          : {}),
        price: publicPrice(prices.get(variant.id) ?? null),
        availability: publicAvailability(
          product.fulfilmentType,
          variant.inventory,
        ),
      });
      catalogueMark('availability', performance.now() - started);
    }
    return variants;
  }

  private async projectMedia(product: IdentityRecord) {
    const media = await catalogueStage('media', () =>
      publicMedia(product.media, product.id, this.storage, this.cloud),
    );
    return { ...product, media };
  }

  private async project(
    product: PublicRecord,
    prices: ReadonlyMap<string, VariantPriceResult>,
  ) {
    const {
      makingChargeRule: _makingCharge,
      variants: _variants,
      options,
      ...identity
    } = product;
    return {
      ...(await this.projectMedia(identity)),
      options,
      variants: this.projectVariants(product, prices),
    };
  }
}
