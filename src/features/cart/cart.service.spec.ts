import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { CartTokenService } from './cart-token.service.js';
import { MemoryImages } from '../../../test/helpers/memory-images.js';
import { CloudinaryImageStorage } from '../catalogue/cloudinary-image-storage.service.js';
import {
  CartService,
  type CartResponse,
  type CartItemResponse,
} from './cart.service.js';

const cartIdentity = {
  id: '04729bb7-95cf-4131-9664-d17365380d4a',
  publicId: '53544e6c-f375-416d-9dc4-bd565c7c3713',
  expiresAt: new Date('2026-12-04T00:00:00.000Z'),
};
const token = new CartTokenService().generate();
const emptyResponse: CartResponse = {
  cartId: cartIdentity.publicId,
  expiresAt: cartIdentity.expiresAt.toISOString(),
  currency: 'INR',
  maxItemQuantity: 10,
  items: [],
  subtotal: '0.00',
  pricingComplete: true,
  validForCheckoutHandoff: false,
};

function variantForMutation(available = 10) {
  return {
    id: '03625027-851c-43cc-9721-f31fb33df929',
    product: { fulfilmentType: 'READY_TO_SHIP' },
    inventory: { quantityOnHand: available, quantityReserved: 0 },
  };
}

function storedCart(overrides: Partial<CartItemResponse> = {}) {
  return {
    id: cartIdentity.id,
    publicId: cartIdentity.publicId,
    expiresAt: cartIdentity.expiresAt,
    items: [
      {
        id: '3ca1019e-f9b8-4382-8e43-7763c0b9eb48',
        publicId: '8968fc34-39a1-47b7-8abf-68fd5af35273',
        quantity: overrides.quantity ?? 2,
        variant: {
          id: '03625027-851c-43cc-9721-f31fb33df929',
          sku: 'SKU-CART',
          isActive: true,
          inventory: { quantityOnHand: 5, quantityReserved: 1 },
          optionSelections: [],
          product: {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Ring',
            slug: 'ring',
            metalCategory: 'SILVER',
            status: 'ACTIVE',
            fulfilmentType: 'READY_TO_SHIP',
            category: { status: 'ACTIVE' },
            media: [],
            variants: [{ id: 'default' }],
          },
        },
      },
    ],
  };
}

function createSubject() {
  const cart = { findUnique: vi.fn().mockResolvedValue(storedCart()) };
  const tx = {
    cart,
    $queryRaw: vi.fn().mockResolvedValue([cartIdentity]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    cartItem: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue({
        id: 'item-internal',
        publicId: '8968fc34-39a1-47b7-8abf-68fd5af35273',
        cartId: cartIdentity.id,
        variantId: variantForMutation().id,
        quantity: 1,
      }),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    productVariant: {
      findFirst: vi.fn().mockResolvedValue(variantForMutation()),
    },
  };
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue([cartIdentity]),
    $transaction: vi.fn(async (work: (client: typeof tx) => unknown) =>
      work(tx),
    ),
    cart,
  } as unknown as PrismaService;
  const pricing = {
    calculateVariantPriceInTransaction: vi.fn().mockResolvedValue({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '100.00',
      breakdown: {
        pricingMode: 'FIXED',
        fixedSellingPrice: '100.00',
        metalValue: null,
        makingCharge: null,
        components: [],
      },
    }),
  } as unknown as PricingService;
  const config = {
    getOrThrow: vi.fn((key: keyof EnvironmentVariables) =>
      key === 'CART_TTL_DAYS' ? 30 : 10,
    ),
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const storage = new MemoryImages();
  const cloud = new CloudinaryImageStorage(
    new ConfigService({
      CLOUDINARY_CLOUD_NAME: 'test-cloud',
      CLOUDINARY_API_KEY: '12345',
      CLOUDINARY_API_SECRET: 'private-secret',
    }),
  );
  const service = new CartService(
    prisma,
    pricing,
    new CartTokenService(),
    config,
    storage,
    cloud,
  );
  return {
    service,
    prisma: prisma as any,
    tx,
    pricing: pricing as any,
    storage,
    cloud,
  };
}

describe('live cart public media visibility', () => {
  function mediaFixture() {
    const f = createSubject();
    const stored = storedCart() as any;
    const product = stored.items[0].variant.product;
    const image = {
      id: 'image',
      productId: product.id,
      mediaType: 'IMAGE',
      mediaUrl: `/media/${'a'.repeat(32)}.png`,
      altText: 'Ring',
      displayOrder: 0,
      isPrimary: true,
      storageProvider: 'local',
      processingStatus: 'READY',
      cloudinaryPublicId: null,
      cloudinaryAssetId: null,
      version: null,
      deliveryType: null,
      width: null,
      height: null,
      format: null,
      byteSize: null,
    };
    product.media = [image];
    f.storage.images.set('a'.repeat(32) + '.png', Buffer.from('test image'));
    f.tx.cart.findUnique.mockResolvedValue(stored);
    return { ...f, stored, product, image };
  }
  it('projects backed local images and rechecks processing/storage on every read without changing price/stock', async () => {
    const f = mediaFixture();
    const read = () => f.service.getGuestCart(token);
    const initial = await read();
    expect(initial.items[0]?.product?.metalCategory).toBe('SILVER');
    expect(initial.items[0]?.product?.primaryImage).toEqual({
      url: f.image.mediaUrl,
      altText: 'Ring',
    });
    expect(initial).toMatchObject({
      subtotal: '200.00',
      validForCheckoutHandoff: true,
      items: [{ availability: { availableQuantity: 4 } }],
    });
    for (const status of ['PENDING', 'FAILED']) {
      f.image.processingStatus = status;
      const result = await read();
      expect(result.items[0]?.product?.primaryImage).toBeNull();
      expect(result.subtotal).toBe(initial.subtotal);
    }
    f.image.processingStatus = 'READY';
    f.storage.images.clear();
    expect((await read()).items[0]?.product?.primaryImage).toBeNull();
  });
  it('projects only ready, public Cloudinary identities owned by the product', async () => {
    const f = mediaFixture();
    Object.assign(f.image, {
      storageProvider: 'cloudinary',
      cloudinaryPublicId: `shubhamkriti/products/${f.product.id}/${'b'.repeat(32)}`,
      cloudinaryAssetId: 'asset',
      version: 1795900000,
      deliveryType: 'upload',
      width: 20,
      height: 30,
      format: 'png',
      byteSize: 400,
    });
    const read = () => f.service.getGuestCart(token);
    expect((await read()).items[0]?.product?.primaryImage?.url).toContain(
      'https://res.cloudinary.com/test-cloud/image/upload/',
    );
    for (const changes of [
      { processingStatus: 'PENDING' },
      { processingStatus: 'FAILED' },
      { deliveryType: 'authenticated' },
      { cloudinaryAssetId: null },
      { cloudinaryPublicId: 'other-app/asset' },
      { version: null },
    ]) {
      const previous = { ...f.image };
      Object.assign(f.image, changes);
      expect((await read()).items[0]?.product?.primaryImage).toBeNull();
      Object.assign(f.image, previous);
    }
  });
  it.each(['DRAFT', 'ARCHIVED'])(
    'does not expose withdrawn %s products or their media',
    async (status) => {
      const f = mediaFixture();
      f.product.status = status;
      const result = await f.service.getGuestCart(token);
      expect(result.items[0]).toMatchObject({
        product: null,
        availability: { status: 'UNAVAILABLE' },
      });
    },
  );
  it('withholds media for inactive categories, inactive variants and absent public defaults', async () => {
    const f = mediaFixture();
    f.product.category.status = 'INACTIVE';
    expect((await f.service.getGuestCart(token)).items[0]?.product).toBeNull();
    f.product.category.status = 'ACTIVE';
    f.stored.items[0].variant.isActive = false;
    expect((await f.service.getGuestCart(token)).items[0]?.product).toBeNull();
    f.stored.items[0].variant.isActive = true;
    f.product.variants = [];
    expect(
      (await f.service.getGuestCart(token)).items[0]?.product?.primaryImage,
    ).toBeNull();
  });
  it('uses the next eligible image if the primary is pending; no eligible image becomes null', async () => {
    const f = mediaFixture();
    f.image.processingStatus = 'PENDING';
    f.product.media.push({
      ...f.image,
      id: 'second',
      processingStatus: 'READY',
      isPrimary: false,
    });
    expect(
      (await f.service.getGuestCart(token)).items[0]?.product?.primaryImage,
    ).not.toBeNull();
    f.product.media = [];
    expect(
      (await f.service.getGuestCart(token)).items[0]?.product?.primaryImage,
    ).toBeNull();
  });
});

describe('CartService', () => {
  it('retries an aborted serialization transaction but never replays an uncertain failure', async () => {
    const first = createSubject();
    first.prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Serialization failure', {
        code: 'P2034',
        clientVersion: 'test',
      }),
    );
    await first.service.addItem(token, variantForMutation().id, 1);
    expect(first.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(first.tx.cartItem.create).toHaveBeenCalledOnce();

    const uncertain = createSubject();
    uncertain.prisma.$transaction.mockRejectedValueOnce(
      new Error('Connection lost during commit'),
    );
    await expect(
      uncertain.service.addItem(token, variantForMutation().id, 1),
    ).rejects.toThrow('Connection lost during commit');
    expect(uncertain.prisma.$transaction).toHaveBeenCalledOnce();
  });

  describe.each(['guest', 'customer'])(
    '%s publication and pricing boundary',
    (owner) => {
      const read = (service: CartService) =>
        owner === 'guest'
          ? service.getGuestCart(token)
          : service.getCustomerCart('customer-id');

      it.each(['DRAFT', 'ARCHIVED'])(
        'preserves a formerly ACTIVE line after %s without private data or prices',
        async (status) => {
          const { service, prisma, pricing, tx } = createSubject();
          const stored = storedCart();
          prisma.cart.findUnique.mockResolvedValue(stored);
          const active =
            owner === 'guest'
              ? await service.addItem(token, variantForMutation().id, 2)
              : await service.addCustomerItem(
                  'customer-id',
                  variantForMutation().id,
                  2,
                );
          expect(active.items[0]).toMatchObject({
            product: { name: 'Ring' },
            variant: { sku: 'SKU-CART' },
            pricing: { unitPrice: '100.00' },
            lineTotal: '200.00',
          });
          pricing.calculateVariantPriceInTransaction.mockClear();
          stored.items[0]!.variant.product.status = status;
          const result = await read(service);
          expect(result.items[0]).toEqual({
            itemId: stored.items[0]!.publicId,
            variantId: stored.items[0]!.variant.id,
            quantity: 2,
            product: null,
            variant: null,
            fulfilmentType: null,
            pricing: {
              status: 'UNAVAILABLE',
              currency: 'INR',
              unitPrice: null,
            },
            lineTotal: null,
            availability: {
              status: 'UNAVAILABLE',
              stockCheckApplied: false,
              availableQuantity: null,
            },
          });
          expect(result).toMatchObject({
            subtotal: null,
            pricingComplete: false,
            validForCheckoutHandoff: false,
          });
          expect(
            pricing.calculateVariantPriceInTransaction,
          ).not.toHaveBeenCalled();
          expect(tx.cartItem.deleteMany).not.toHaveBeenCalled();
          const serialized = JSON.stringify(result);
          for (const privateValue of [
            'Ring',
            'ring',
            'SKU-CART',
            '100.00',
            'breakdown',
            'reason',
            'metalRateId',
            'components',
          ])
            expect(serialized).not.toContain(privateValue);

          // Add/quantity checks already reject withdrawn lines; the same projection
          // also protects responses after mutating another item in a mixed cart.
          tx.productVariant.findFirst.mockResolvedValue(null);
          const add =
            owner === 'guest'
              ? service.addItem(token, variantForMutation().id, 1)
              : service.addCustomerItem(
                  'customer-id',
                  variantForMutation().id,
                  1,
                );
          await expect(add).rejects.toThrow(
            'Sellable product variant was not found',
          );
          const update =
            owner === 'guest'
              ? service.updateItem(token, stored.items[0]!.publicId, 1)
              : service.updateCustomerItem(
                  'customer-id',
                  stored.items[0]!.publicId,
                  1,
                );
          await expect(update).rejects.toThrow(
            'Sellable product variant was not found',
          );
        },
      );

      it.each(['variant', 'category'])(
        'redacts an inactive %s',
        async (withdrawn) => {
          const { service, prisma, pricing } = createSubject();
          const stored = storedCart();
          if (withdrawn === 'variant')
            stored.items[0]!.variant.isActive = false;
          else stored.items[0]!.variant.product.category.status = 'INACTIVE';
          prisma.cart.findUnique.mockResolvedValue(stored);
          expect((await read(service)).items[0]).toMatchObject({
            product: null,
            variant: null,
            pricing: { status: 'UNAVAILABLE', unitPrice: null },
            lineTotal: null,
          });
          expect(
            pricing.calculateVariantPriceInTransaction,
          ).not.toHaveBeenCalled();
        },
      );

      it('allows only customer pricing fields in active and inspection responses', async () => {
        const { service, pricing } = createSubject();
        let result = await read(service);
        expect(result.items[0]!.pricing).toEqual({
          status: 'AVAILABLE',
          currency: 'INR',
          unitPrice: '100.00',
        });
        pricing.calculateVariantPriceInTransaction.mockResolvedValue({
          status: 'INSPECTION_REQUIRED',
          currency: 'INR',
          unitPrice: null,
          breakdown: null,
          reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
          metadata: { debug: true },
        });
        result = await read(service);
        expect(result.items[0]!.pricing).toEqual({
          status: 'INSPECTION_REQUIRED',
          currency: 'INR',
          unitPrice: null,
          message: 'Price confirmation is required.',
        });
        for (const internal of [
          'breakdown',
          'reason',
          'metadata',
          'components',
        ])
          expect(JSON.stringify(result)).not.toContain(internal);
      });
    },
  );
  it('creates a guest cart and returns the raw token only to the caller', async () => {
    const { service, prisma } = createSubject();
    const created = await service.createGuestCart();
    expect(created.guestToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(created.cart).toEqual(emptyResponse);
    expect(prisma.$queryRaw).toHaveBeenCalledOnce();
  });

  it('adds a new variant', async () => {
    const { service, tx } = createSubject();
    vi.spyOn(service, 'getGuestCart').mockResolvedValue(emptyResponse);
    await service.addItem(token, variantForMutation().id, 2);
    expect(tx.cartItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        cartId: cartIdentity.id,
        variantId: variantForMutation().id,
        quantity: 2,
      }),
    });
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
  });

  it('increments an already-present variant under the cart lock', async () => {
    const { service, tx } = createSubject();
    tx.cartItem.findUnique.mockResolvedValue({ id: 'existing', quantity: 2 });
    vi.spyOn(service, 'getGuestCart').mockResolvedValue(emptyResponse);
    await service.addItem(token, variantForMutation().id, 3);
    expect(tx.cartItem.update).toHaveBeenCalledWith({
      where: { id: 'existing' },
      data: { quantity: 5 },
    });
  });

  it('updates item quantity', async () => {
    const { service, tx } = createSubject();
    vi.spyOn(service, 'getGuestCart').mockResolvedValue(emptyResponse);
    await service.updateItem(token, '8968fc34-39a1-47b7-8abf-68fd5af35273', 4);
    expect(tx.cartItem.update).toHaveBeenCalledWith({
      where: { id: 'item-internal' },
      data: { quantity: 4 },
    });
  });

  it('removes an owned item', async () => {
    const { service, tx } = createSubject();
    vi.spyOn(service, 'getGuestCart').mockResolvedValue(emptyResponse);
    await service.removeItem(token, '8968fc34-39a1-47b7-8abf-68fd5af35273');
    expect(tx.cartItem.deleteMany).toHaveBeenCalledWith({
      where: {
        publicId: '8968fc34-39a1-47b7-8abf-68fd5af35273',
        cartId: cartIdentity.id,
      },
    });
  });

  it('clears all owned items', async () => {
    const { service, tx } = createSubject();
    vi.spyOn(service, 'getGuestCart').mockResolvedValue(emptyResponse);
    await service.clearCart(token);
    expect(tx.cartItem.deleteMany).toHaveBeenCalledWith({
      where: { cartId: cartIdentity.id },
    });
  });

  it.each([0, -1, 1.5, 11, Number.NaN])(
    'rejects invalid quantity %s',
    async (quantity) => {
      const { service } = createSubject();
      await expect(
        service.addItem(token, variantForMutation().id, quantity),
      ).rejects.toThrow(/between 1 and 10/i);
    },
  );

  it('rejects missing or inactive catalogue variants', async () => {
    const { service, tx } = createSubject();
    tx.productVariant.findFirst.mockResolvedValue(null);
    await expect(
      service.addItem(token, variantForMutation().id, 1),
    ).rejects.toThrow(/sellable product variant/i);
  });

  it('rejects requested stock beyond current availability without reserving', async () => {
    const { service, tx } = createSubject();
    tx.productVariant.findFirst.mockResolvedValue(variantForMutation(1));
    await expect(
      service.addItem(token, variantForMutation().id, 2),
    ).rejects.toThrow(/do not reserve inventory/i);
    expect(tx.cartItem.create).not.toHaveBeenCalled();
  });

  it('recalculates server pricing and stock on retrieval', async () => {
    const { service, pricing, tx, prisma } = createSubject();
    const result = await service.getGuestCart(token);
    expect(pricing.calculateVariantPriceInTransaction).toHaveBeenCalledWith(
      tx,
      variantForMutation().id,
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'RepeatableRead',
      maxWait: 5_000,
      timeout: 30_000,
    });
    expect(result).toMatchObject({
      subtotal: '200.00',
      pricingComplete: true,
      validForCheckoutHandoff: true,
      items: [
        {
          quantity: 2,
          lineTotal: '200.00',
          availability: {
            status: 'AVAILABLE',
            availableQuantity: 4,
          },
        },
      ],
    });
  });

  it('returns explicit inspection-required pricing without a misleading subtotal', async () => {
    const { service, pricing } = createSubject();
    pricing.calculateVariantPriceInTransaction.mockResolvedValue({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    });
    const result = await service.getGuestCart(token);
    expect(result).toMatchObject({
      subtotal: null,
      pricingComplete: false,
      validForCheckoutHandoff: false,
      items: [
        {
          lineTotal: null,
          availability: { status: 'INSPECTION_REQUIRED' },
        },
      ],
    });
  });

  it('marks stale stock as insufficient without changing quantity', async () => {
    const { service, prisma } = createSubject();
    const cart = storedCart();
    cart.items[0]!.variant.inventory = {
      quantityOnHand: 2,
      quantityReserved: 1,
    };
    prisma.cart.findUnique.mockResolvedValue(cart);
    const result = await service.getGuestCart(token);
    expect(result.items[0]).toMatchObject({
      quantity: 2,
      availability: {
        status: 'INSUFFICIENT_STOCK',
        availableQuantity: 1,
      },
    });
  });

  it('rejects malformed, foreign, and expired guest ownership identically', async () => {
    const malformed = createSubject();
    await expect(malformed.service.getGuestCart('bad')).rejects.toThrow(
      'Cart was not found or has expired',
    );
    const unknown = createSubject();
    unknown.prisma.$queryRaw.mockResolvedValue([]);
    await expect(unknown.service.getGuestCart(token)).rejects.toThrow(
      'Cart was not found or has expired',
    );
  });
});
