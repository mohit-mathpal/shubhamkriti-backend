import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import type { ProductDto } from './catalogue.dto.js';
import { CatalogueService } from './catalogue.service.js';
import { withMediaDeadline } from './media-deadline.js';

const actor: AuthenticatedPrincipal = {
  subjectId: randomUUID(),
  subjectType: 'ADMIN',
  sessionId: randomUUID(),
  permissions: new Set(['pricing.update']),
  roleCodes: ['ADMIN'],
  rolePermissions: new Map([['ADMIN', new Set(['pricing.update'])]]),
};
const input = (extra: Partial<ProductDto> = {}): ProductDto => ({
  name: 'Lotus Gold Ring',
  categoryId: randomUUID(),
  description: '',
  metalCategory: 'GOLD_18K',
  fulfilmentType: 'MADE_TO_ORDER',
  initialVariant: {
    sku: '54333',
    netMetalWeight: '2.8',
    weightUnit: 'GRAM',
    pricing: { pricingMode: 'FIXED', fixedSellingPrice: '60000' },
  },
  makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '4500' },
  ...extra,
});
const knownError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('Database operation failed', {
    code,
    clientVersion: '7.10.1',
    meta,
  });
function fixture() {
  const tx = {
    $queryRaw: vi.fn(async () => []),
    category: { findUnique: vi.fn(async () => ({ status: 'ACTIVE' })) },
    product: {
      findUnique: vi.fn(
        async (args: {
          where: { id?: string; slug?: string };
          select?: { id: boolean };
        }) =>
          args.where.id
            ? {
                id: args.where.id,
                status: 'DRAFT',
                fulfilmentType: 'READY_TO_SHIP',
              }
            : null,
      ),
      create: vi.fn(async (args: Prisma.ProductCreateArgs) => ({
        id: 'created',
        ...args.data,
      })),
      update: vi.fn(async (args: Prisma.ProductUpdateArgs) => ({
        id: args.where.id,
        ...args.data,
      })),
    },
    productVariant: {
      findFirst: vi.fn(async () => ({
        id: 'variant',
        isDefault: true,
        isActive: true,
      })),
      create: vi.fn(async (args: Prisma.ProductVariantCreateArgs) => ({
        id: 'variant',
        ...args.data,
      })),
      update: vi.fn(async (args: Prisma.ProductVariantUpdateArgs) => ({
        id: args.where.id,
        ...args.data,
      })),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => Promise<unknown>) =>
      work(tx),
    ),
  };
  const audit = { recordWith: vi.fn(async () => undefined) };
  const service = new CatalogueService(
    prisma as unknown as PrismaService,
    audit as unknown as AuditService,
  );
  return { service, tx, audit };
}
const skuMessage = 'SKU 54333 is already in use. Enter a different SKU.';

describe('initial variant stock', () => {
  const stockActor = {
    ...actor,
    permissions: new Set([
      'pricing.update',
      'inventory.read',
      'inventory.adjust',
    ]),
  };
  it.each([0, 1, 2, 3])(
    'creates products and extra variants with %i pieces in the catalogue transaction',
    async (quantity) => {
      const { service, tx } = fixture();
      const variant = { ...input().initialVariant, initialQuantity: quantity };
      await service.createProduct(
        input({ fulfilmentType: 'READY_TO_SHIP', initialVariant: variant }),
        stockActor,
      );
      await service.saveVariant('product', undefined, variant, stockActor);
      const initial = tx.product.create.mock.calls[0]![0].data.variants!
        .create as Prisma.ProductVariantCreateWithoutProductInput;
      const additional = tx.productVariant.create.mock.calls[0]![0].data;
      for (const created of [initial, additional]) {
        expect(created.inventory?.create).toMatchObject({
          quantityOnHand: quantity,
          quantityReserved: 0,
        });
        if (quantity > 0)
          expect(created.inventory?.create?.movements?.create).toMatchObject({
            movementType: 'STOCK_IN',
            quantity,
            quantityBefore: 0,
            quantityAfter: quantity,
            actorStaffId: actor.subjectId,
            reason: 'Initial stock on variant creation',
          });
        else expect(created.inventory?.create?.movements).toBeUndefined();
      }
    },
  );
  it('does not allow setting stock without both inventory permissions', async () => {
    for (const permissions of [[], ['inventory.read'], ['inventory.adjust']]) {
      const { service, tx } = fixture();
      const denied = {
        ...actor,
        permissions: new Set(['pricing.update', ...permissions]),
      };
      const variant = { ...input().initialVariant, initialQuantity: 2 };
      await expect(
        service.createProduct(
          input({ fulfilmentType: 'READY_TO_SHIP', initialVariant: variant }),
          denied,
        ),
      ).rejects.toThrow('inventory.read and inventory.adjust');
      await expect(
        service.saveVariant('product', undefined, variant, denied),
      ).rejects.toThrow('inventory.read and inventory.adjust');
      expect(tx.product.create).not.toHaveBeenCalled();
      expect(tx.productVariant.create).not.toHaveBeenCalled();
    }
  });
  it('rejects positive stock on made-to-order products before creation', async () => {
    const { service, tx } = fixture();
    await expect(
      service.createProduct(
        input({
          initialVariant: { ...input().initialVariant, initialQuantity: 1 },
        }),
        stockActor,
      ),
    ).rejects.toThrow('Made-to-order');
    expect(tx.product.create).not.toHaveBeenCalled();
  });
  it('cannot use variant updates to reset reserved stock', async () => {
    const { service, tx } = fixture();
    await expect(
      service.saveVariant(
        'product',
        'variant',
        { sku: 'SKU', initialQuantity: 2 },
        stockActor,
      ),
    ).rejects.toThrow('Invalid catalogue');
    expect(tx.productVariant.update).not.toHaveBeenCalled();
  });
});

describe('media mutation deadlines', () => {
  function mediaFixture() {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      product: { findUnique: vi.fn(async () => ({ id: 'product' })) },
      productMedia: {
        findFirst: vi.fn(async () => ({ id: 'media' })),
        delete: vi.fn(async () => ({ id: 'media' })),
      },
    };
    const prisma = {
      $transaction: vi.fn(
        async (
          work: (client: typeof tx) => Promise<unknown>,
          _options?: { maxWait: number; timeout: number },
        ) => work(tx),
      ),
    };
    const audit = { recordWith: vi.fn(async () => {}) };
    const service = new CatalogueService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
    );
    return { tx, prisma, service };
  }
  it('passes remaining time into the database transaction instead of renewing its budget', async () => {
    const f = mediaFixture();
    await withMediaDeadline(4_000, () =>
      f.service.removeMedia('product', 'media', actor),
    );
    const options = f.prisma.$transaction.mock.calls[0]?.[1] as {
      maxWait: number;
      timeout: number;
    };
    expect(options.maxWait).toBeGreaterThan(0);
    expect(options.maxWait + options.timeout).toBeLessThanOrEqual(3_000);
    expect(f.tx.productMedia.delete).toHaveBeenCalledOnce();
  });
  it('does not mutate after a disconnect while waiting for the catalogue lock', async () => {
    const f = mediaFixture();
    const disconnected = new AbortController();
    f.tx.$queryRaw.mockImplementationOnce(async () => {
      disconnected.abort();
      return [];
    });
    await expect(
      withMediaDeadline(
        60_000,
        () => f.service.removeMedia('product', 'media', actor),
        disconnected.signal,
      ),
    ).rejects.toThrow('interrupted');
    expect(f.tx.productMedia.delete).not.toHaveBeenCalled();
  });
  it('observes a successful commit even if the caller disconnects after the mutation', async () => {
    const f = mediaFixture();
    const disconnected = new AbortController();
    f.tx.productMedia.delete.mockImplementationOnce(async () => {
      disconnected.abort();
      return { id: 'media' };
    });
    await expect(
      withMediaDeadline(
        60_000,
        () => f.service.removeMedia('product', 'media', actor),
        disconnected.signal,
      ),
    ).resolves.toEqual({ id: 'media' });
  });
});

describe('catalogue SKU conflicts', () => {
  it('creates a product with a unique SKU', async () => {
    const { service, tx, audit } = fixture();
    await service.createProduct(input(), actor);
    expect(tx.product.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          variants: { create: expect.objectContaining({ sku: '54333' }) },
        }),
      }),
    );
    expect(audit.recordWith).toHaveBeenCalledOnce();
  });
  it.each([
    { target: ['sku'], modelName: 'Product' },
    { target: 'ProductVariant_sku_key' },
    {
      driverAdapterError: {
        cause: { constraint: { index: 'ProductVariant_sku_key' } },
      },
    },
    { driverAdapterError: { cause: { constraint: { fields: ['sku'] } } } },
  ])('maps a nested product SKU P2002 accurately: %j', async (meta) => {
    const { service, tx, audit } = fixture();
    tx.product.create.mockRejectedValueOnce(knownError('P2002', meta));
    const error = await service
      .createProduct(input(), actor)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toEqual({
      statusCode: 409,
      message: skuMessage,
      fieldErrors: { sku: skuMessage },
    });
    expect(audit.recordWith).not.toHaveBeenCalled();
  });
  it('allows retaining an existing variant SKU', async () => {
    const { service, tx } = fixture();
    await service.saveVariant('product', 'variant', { sku: '54333' }, actor);
    expect(tx.productVariant.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'variant' },
        data: expect.objectContaining({ sku: '54333' }),
      }),
    );
  });
  it('maps a conflicting SKU on variant update and creation', async () => {
    for (const id of ['variant', undefined]) {
      const { service, tx } = fixture();
      const operation = id
        ? tx.productVariant.update
        : tx.productVariant.create;
      operation.mockRejectedValueOnce(knownError('P2002', { target: ['sku'] }));
      await expect(
        service.saveVariant(
          'product',
          id,
          id ? { sku: '54333' } : input().initialVariant,
          actor,
        ),
      ).rejects.toThrow(skuMessage);
    }
  });
  it.each([
    ['P2002', { target: ['productId', 'isDefault'] }],
    ['P2002', { target: 'Another_sku_key' }],
    ['P2002', {}],
    ['P2003', { target: ['sku'] }],
    ['P2004', { target: ['sku'] }],
    ['P2034', { target: ['sku'] }],
  ])('does not mislabel unrelated %s errors: %j', async (code, meta) => {
    const { service, tx } = fixture();
    tx.product.create.mockRejectedValueOnce(knownError(code, meta));
    const error = await service
      .createProduct(input(), actor)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).not.toHaveProperty(
      'fieldErrors',
    );
    expect((error as Error).message).not.toContain('SKU');
  });
  it('keeps not-found and unexpected errors distinct', async () => {
    const { service, tx } = fixture();
    tx.product.create.mockRejectedValueOnce(knownError('P2025'));
    await expect(service.createProduct(input(), actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const error = new Error('Connection lost');
    tx.product.create.mockRejectedValueOnce(error);
    await expect(service.createProduct(input(), actor)).rejects.toBe(error);
  });
  it('reports an explicit duplicate product slug as a slug error', async () => {
    const { service, tx } = fixture();
    tx.product.create.mockRejectedValueOnce(
      knownError('P2002', { target: ['slug'] }),
    );
    const error = await service
      .createProduct(input({ slug: 'ring' }), actor)
      .catch((e: unknown) => e);
    expect((error as ConflictException).getResponse()).toMatchObject({
      fieldErrors: {
        slug: 'URL slug ring is already in use. Enter a different URL slug.',
      },
    });
  });
});

describe('automatic product slugs', () => {
  it.each([
    ['Lotus Gold Ring', 'lotus-gold-ring'],
    ['  Café & GOLD -- Ring! ', 'cafe-gold-ring'],
    ['अंगूठी', 'product'],
    ['a'.repeat(200), 'a'.repeat(180)],
  ])('generates a valid slug for %s', async (name, slug) => {
    const { service, tx } = fixture();
    await service.createProduct(input({ name: name.trim() }), actor);
    expect(tx.product.create.mock.calls[0]![0].data.slug).toBe(slug);
  });
  it('checks successive suffixes when product names collide', async () => {
    const { service, tx } = fixture();
    tx.product.findUnique.mockImplementation(async (args) =>
      ['lotus-gold-ring', 'lotus-gold-ring-2'].includes(args.where.slug ?? '')
        ? { id: 'existing', status: 'DRAFT', fulfilmentType: 'READY_TO_SHIP' }
        : null,
    );
    await service.createProduct(input(), actor);
    expect(tx.product.create.mock.calls[0]![0].data.slug).toBe(
      'lotus-gold-ring-3',
    );
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
  });
  it('preserves explicit slugs and does not regenerate on name edits', async () => {
    const { service, tx } = fixture();
    await service.createProduct(input({ slug: 'custom-ring' }), actor);
    expect(tx.product.create.mock.calls[0]![0].data.slug).toBe('custom-ring');
    await service.updateProduct('product', { name: 'Changed name' }, actor);
    expect(tx.product.update.mock.calls[0]![0].data).toEqual({
      name: 'Changed name',
    });
  });
});
