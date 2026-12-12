import { NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PublicCatalogueService } from './public-catalogue.service.js';
import { PublicProductsDto } from './public-catalogue.dto.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { AdminPricingService } from '../admin-pricing/admin-pricing.service.js';
import type { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { MemoryImages } from '../../../test/helpers/memory-images.js';
import { ConfigService } from '@nestjs/config';
import { CloudinaryImageStorage } from './cloudinary-image-storage.service.js';

function fixture(
  fulfilmentType = 'READY_TO_SHIP',
  quantity = 3,
  priceStatus = 'AVAILABLE',
) {
  const record = {
    id: 'product',
    name: 'Ring',
    slug: 'ring',
    description: 'A ring',
    metalCategory: 'SILVER',
    fulfilmentType,
    category: { id: 'category', name: 'Rings', slug: 'rings' },
    options: [],
    media: [
      {
        id: 'media',
        mediaType: 'IMAGE',
        storageProvider: 'local',
        processingStatus: 'READY',
        mediaUrl: '/media/legacy.jpg',
        altText: 'Ring',
        displayOrder: 0,
        isPrimary: true,
      },
    ],
    variants: [
      {
        id: 'variant',
        sku: 'RING-1',
        netMetalWeight: new Prisma.Decimal('2.500000'),
        weightUnit: 'GRAM',
        isDefault: true,
        optionSelections: [],
        inventory: { quantityOnHand: quantity, quantityReserved: 1 },
      },
    ],
  };
  const tx = {
    product: {
      findMany: vi.fn(async () => [record]),
      count: vi.fn(async () => 1),
      findFirst: vi.fn(async () => record),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (work: (client: unknown) => Promise<unknown>) =>
      work(tx),
    ),
    category: { findMany: vi.fn(async () => []) },
  };
  const pricing = {
    calculateProjectedVariantPrices: vi.fn(
      async () =>
        new Map([
          [
            'variant',
            {
              status: priceStatus,
              currency: 'INR',
              unitPrice: priceStatus === 'AVAILABLE' ? '1234.57' : null,
              reason: 'SECRET_RATE_REASON',
              breakdown: { makingCharge: 'private' },
            },
          ],
        ]),
    ),
  };
  const storage = new MemoryImages();
  const service = new PublicCatalogueService(
    prisma as unknown as PrismaService,
    pricing as unknown as PricingService,
    storage,
  );
  return { service, tx, pricing, record, prisma, storage };
}
describe('Public catalogue projection', () => {
  it('projects only ready published Cloudinary assets owned by this product without a provider lookup', async () => {
    const f = fixture();
    const productId = '11111111-1111-4111-8111-111111111111';
    f.record.id = productId;
    const image = Object.assign(f.record.media[0]!, {
      storageProvider: 'cloudinary',
      processingStatus: 'READY',
      deliveryType: 'upload',
      cloudinaryPublicId: `shubhamkriti/products/${productId}/${'a'.repeat(32)}`,
      cloudinaryAssetId: 'asset',
      version: 1795900000,
      width: 30,
      height: 20,
      format: 'png',
      byteSize: 400,
    });
    const cloud = new CloudinaryImageStorage(
      new ConfigService({
        CLOUDINARY_CLOUD_NAME: 'test-cloud',
        CLOUDINARY_API_KEY: '12345',
        CLOUDINARY_API_SECRET: 'private-secret',
      }),
    );
    const lookup = vi.spyOn(cloud, 'metadata');
    const service = new PublicCatalogueService(
      f.prisma as unknown as PrismaService,
      f.pricing as unknown as PricingService,
      f.storage,
      cloud,
    );
    const result = await service.detail('ring');
    expect(result.media[0]).toMatchObject({
      mediaUrl: `https://res.cloudinary.com/test-cloud/image/upload/v1795900000/${image.cloudinaryPublicId}.png`,
      width: 30,
      height: 20,
    });
    expect(JSON.stringify(result.media)).not.toContain('cloudinaryAssetId');
    expect(lookup).not.toHaveBeenCalled();
    for (const changes of [
      { processingStatus: 'PENDING' },
      { deliveryType: 'authenticated' },
      { cloudinaryPublicId: 'another-app/asset' },
    ]) {
      const snapshot = { ...image };
      Object.assign(image, changes);
      expect((await service.detail('ring')).media).toEqual([]);
      Object.assign(image, snapshot);
    }
  });
  it('uses the unchanged engine for fresh public prices after versioned shared configuration saves', async () => {
    const f = fixture();
    let rule = {
      id: 'rule',
      productId: 'product',
      method: 'PER_GRAM',
      chargeValue: new Prisma.Decimal('10'),
      currencyCode: 'INR',
      updatedAt: new Date('2026-01-01'),
    };
    const variant = () => ({
      ...f.record.variants[0]!,
      productId: 'product',
      isActive: true,
      pricing: {
        id: 'pricing',
        pricingMode: 'DYNAMIC',
        fixedSellingPrice: null,
        currencyCode: 'INR',
      },
      priceComponents: [],
      product: { ...f.record, status: 'ACTIVE', makingChargeRule: rule },
    });
    const tx = {
      ...f.tx,
      product: {
        ...f.tx.product,
        findFirst: vi.fn(async () => ({
          ...f.record,
          makingChargeRule: rule,
          variants: [variant()],
        })),
      },
      $queryRaw: vi.fn().mockResolvedValue([
        {
          id: 'rate',
          metalCategory: 'SILVER',
          rateAmount: new Prisma.Decimal('100'),
          basisWeight: new Prisma.Decimal('1'),
          basisUnit: 'GRAM',
        },
      ]),
      productVariant: {
        findUnique: vi.fn(async () => variant()),
        findFirst: vi.fn(async () => variant()),
      },
      productMakingChargeRule: {
        findUnique: vi.fn(async () => rule),
        upsert: vi.fn(
          async ({
            update,
          }: {
            update: { method: string; chargeValue: string };
          }) => {
            rule = {
              ...rule,
              ...update,
              chargeValue: new Prisma.Decimal(update.chargeValue),
              updatedAt: new Date('2026-01-02'),
            };
            return rule;
          },
        ),
      },
    };
    const db = {
      $transaction: async (work: (client: typeof tx) => Promise<unknown>) =>
        work(tx),
    } as unknown as PrismaService;
    const engine = new PricingService(db);
    const admin = new AdminPricingService(db, engine, {
      recordWith: vi.fn(),
    } as unknown as AuditService);
    const catalogue = new PublicCatalogueService(db, engine, f.storage);
    const actor = {
      subjectId: 'admin',
      subjectType: 'ADMIN',
      sessionId: 'session',
      roleCodes: ['ADMIN'],
      permissions: new Set(['pricing.update']),
      rolePermissions: new Map([['ADMIN', new Set(['pricing.update'])]]),
    } as AuthenticatedPrincipal;
    expect((await catalogue.detail('ring')).variants[0]!.price.unitPrice).toBe(
      '275.00',
    );
    const before = await admin.get('product', 'variant');
    await admin.saveMakingCharges(
      'product',
      'variant',
      {
        method: 'FIXED_PER_PIECE',
        chargeValue: '50.123456',
        expectedMakingChargeVersion: before.makingChargeVersion,
      },
      actor,
    );
    const latest = await catalogue.detail('ring');
    expect(latest.variants[0]!.price).toEqual({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '300.12',
    });
    expect(await admin.preview('product', 'variant')).toMatchObject({
      unitPrice: '300.12',
      breakdown: { metalValue: '250.00', makingCharge: '50.12' },
    });
    for (const field of ['breakdown', 'reason', 'makingCharge', 'metalRateId'])
      expect(JSON.stringify(latest)).not.toContain(field);
  });
  it('uses authoritative pricing inside the same repeatable-read transaction and exposes no configuration', async () => {
    const f = fixture();
    const product = await f.service.detail('ring');
    expect(f.pricing.calculateProjectedVariantPrices).toHaveBeenCalledWith(
      f.tx,
      [expect.objectContaining({ id: 'variant' })],
    );
    expect(product.variants[0]!.price).toEqual({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '1234.57',
    });
    expect(product.variants[0]).not.toHaveProperty('inventory');
    expect(product.variants[0]!.netMetalWeight).toBe('2.5');
    expect(JSON.stringify(product)).not.toContain('SECRET_RATE_REASON');
    expect(JSON.stringify(product)).not.toContain('makingCharge');
    expect(f.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
      timeout: 15000,
    });
  });
  it('preserves null price and a customer-safe message when a rate/configuration is missing', async () => {
    const f = fixture('READY_TO_SHIP', 3, 'INSPECTION_REQUIRED');
    expect((await f.service.detail('ring')).variants[0]!.price).toEqual({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      message: 'Price confirmation is required.',
    });
  });
  it.each([
    ['READY_TO_SHIP', 4, 'IN_STOCK', 3, true, false],
    ['READY_TO_SHIP', 1, 'OUT_OF_STOCK', 0, false, false],
    ['MADE_TO_ORDER', 0, 'MADE_TO_ORDER', 0, false, true],
    ['BOTH', 0, 'MADE_TO_ORDER', 0, false, true],
    ['BOTH', 3, 'IN_STOCK', 2, true, true],
  ] as const)(
    'reports %s stock %i without capacity or dates',
    async (
      fulfilment,
      quantity,
      status,
      availableQuantity,
      readyToShip,
      madeToOrder,
    ) => {
      const f = fixture(fulfilment, quantity);
      expect(
        (await f.service.detail('ring')).variants[0]!.availability,
      ).toEqual({ status, availableQuantity, readyToShip, madeToOrder });
    },
  );
  it('requires ACTIVE category/product/default and filters inactive variants at the database query', async () => {
    const f = fixture();
    await f.service.detail('ring');
    expect(f.tx.product.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          slug: 'ring',
          status: 'ACTIVE',
          category: { status: 'ACTIVE' },
          variants: { some: { isDefault: true, isActive: true } },
        },
        select: expect.objectContaining({
          variants: expect.objectContaining({ where: { isActive: true } }),
        }),
      }),
    );
  });
  it('returns not found for a missing or ineligible product', async () => {
    const f = fixture();
    f.tx.product.findFirst.mockResolvedValue(null as never);
    await expect(f.service.detail('draft')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
  it('filters pagination/search/category/metal/fulfilment and uses stable sorting', async () => {
    const f = fixture();
    const query = Object.assign(new PublicProductsDto(), {
      page: 2,
      limit: 10,
      search: 'ring',
      categoryId: 'category',
      jewelleryGroupId: 'diamond',
      metalFamily: 'GOLD',
      metalCategory: 'SILVER',
      fulfilmentType: 'BOTH',
      sort: 'name_asc',
    });
    const result = await f.service.list(query);
    expect(f.tx.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 10,
        take: 10,
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        where: expect.objectContaining({
          categoryId: 'category',
          AND: [
            { jewelleryGroups: { some: { id: 'diamond', status: 'ACTIVE' } } },
            {
              metalCategory: {
                in: [
                  'GOLD_9K',
                  'GOLD_14K',
                  'GOLD_18K',
                  'GOLD_22K',
                  'GOLD_24K',
                  'GOLD_MULTI_PURITY',
                  'GOLD_UNSPECIFIED',
                ],
              },
            },
          ],
          metalCategory: 'SILVER',
          fulfilmentType: 'BOTH',
          status: 'ACTIVE',
          OR: expect.any(Array),
        }),
      }),
    );
    expect(result).toMatchObject({ total: 1, page: 2, limit: 10 });
  });
  it('omits legacy/broken media and includes only generated backed image keys', async () => {
    const f = fixture();
    const validUrl = `/media/${'a'.repeat(32)}.png`;
    f.record.media.push({
      ...f.record.media[0]!,
      id: 'stored',
      mediaUrl: validUrl,
    });
    f.storage.images.set(`${'a'.repeat(32)}.png`, Buffer.from('bytes'));
    const result = await f.service.detail('ring');
    expect(result.media).toHaveLength(1);
    expect(result.media[0]!.mediaUrl).toBe(validUrl);
  });
  it('never projects an external URL that happens to have a local key after its scheme', async () => {
    const f = fixture();
    const key = `${'a'.repeat(32)}.png`;
    f.record.media[0]!.mediaUrl = `http://${key}`;
    f.storage.images.set(key, Buffer.from('bytes'));
    expect((await f.service.detail('ring')).media).toEqual([]);
  });
});
