import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { configureApplication } from '../src/app.setup.js';
import type { EnvironmentVariables } from '../src/config/environment.validation.js';
import { Prisma } from '../src/generated/prisma/client.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import {
  AccessGuardService,
  CustomerAuthGuard,
} from '../src/features/auth/auth.guards.js';
import type { AuthenticatedPrincipal } from '../src/features/auth/auth.types.js';
import type { AuditService } from '../src/features/auth/audit.service.js';
import { AdminPricingService } from '../src/features/admin-pricing/admin-pricing.service.js';
import { CartController } from '../src/features/cart/cart.controller.js';
import { CustomerCartController } from '../src/features/cart/customer-cart.controller.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CheckoutController } from '../src/features/checkout/checkout.controller.js';
import { CustomerCheckoutController } from '../src/features/checkout/customer-checkout.controller.js';
import { CheckoutService } from '../src/features/checkout/checkout.service.js';
import type { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import type { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { PublicCatalogueService } from '../src/features/catalogue/public-catalogue.service.js';
import { MemoryImages } from './helpers/memory-images.js';

// Real controllers, guards, cart/checkout projections and pricing engine. Only
// persistence/authentication are in-memory; this does not establish DB locking.
describe('Public selling remediation HTTP contract', () => {
  let app: NestExpressApplication;
  let cart: ReturnType<typeof storedCart>;
  let siblingVariant:
    ReturnType<typeof storedCart>['items'][number]['variant'] | undefined;
  let adminPricing: AdminPricingService;
  const customerId = randomUUID();
  const productId = randomUUID();
  const variantId = randomUUID();
  const token = new CartTokenService().generate();
  const identity = {
    id: randomUUID(),
    publicId: randomUUID(),
    customerId: null,
    status: 'ACTIVE',
    expiresAt: new Date('2099-01-01'),
  };
  const contact = {
    fulfilmentMethod: 'SHOWROOM_PICKUP',
    contact: { recipientName: 'Customer', phone: '+919876543210' },
  };
  const actor = {
    subjectId: randomUUID(),
    subjectType: 'ADMIN',
    sessionId: randomUUID(),
    roleCodes: ['ADMIN'],
    permissions: new Set(['pricing.update']),
    rolePermissions: new Map([['ADMIN', new Set(['pricing.update'])]]),
  } satisfies AuthenticatedPrincipal;

  function storedCart() {
    return {
      ...identity,
      items: [
        {
          id: randomUUID(),
          publicId: randomUUID(),
          variantId,
          quantity: 1,
          variant: {
            id: variantId,
            productId,
            sku: 'PUBLIC-SKU',
            isActive: true,
            netMetalWeight: new Prisma.Decimal('2.5'),
            weightUnit: 'GRAM',
            pricing: {
              id: randomUUID(),
              pricingMode: 'DYNAMIC',
              fixedSellingPrice: null as Prisma.Decimal | null,
            },
            priceComponents: [],
            optionSelections: [],
            inventory: null,
            product: {
              id: productId,
              name: 'Public ring',
              slug: 'public-ring',
              status: 'ACTIVE',
              metalCategory: 'SILVER',
              fulfilmentType: 'MADE_TO_ORDER',
              category: { status: 'ACTIVE' },
              variants: [{ id: variantId }],
              media: [
                { mediaUrl: '/media/public.jpg', altText: 'Public image' },
              ],
              makingChargeRule: {
                id: randomUUID(),
                productId,
                method: 'PER_GRAM',
                chargeValue: new Prisma.Decimal('10'),
                currencyCode: 'INR',
                updatedAt: new Date('2026-01-01'),
              },
            },
          },
        },
      ],
    };
  }

  const query = vi.fn(async (sql: { strings?: readonly string[] }) => {
    if (sql.strings?.join('').includes('FROM "MetalRate"'))
      return [
        {
          id: 'internal-rate-id',
          rateAmount: new Prisma.Decimal('100'),
          basisWeight: new Prisma.Decimal('1'),
          basisUnit: 'GRAM',
        },
      ];
    return [identity];
  });
  const write = vi.fn(async () => 1);
  function findVariant(id: string) {
    return id === siblingVariant?.id
      ? siblingVariant
      : (cart.items.find((item) => item.variant.id === id)?.variant ?? null);
  }
  const tx = {
    $queryRaw: query,
    $executeRaw: write,
    cart: { findUnique: async () => cart, findFirst: async () => identity },
    product: {
      findFirst: async () => {
        const {
          id,
          name,
          slug,
          metalCategory,
          fulfilmentType,
          category,
          media,
        } = cart.items[0]!.variant.product;
        return {
          id,
          name,
          slug,
          metalCategory,
          fulfilmentType,
          category,
          media,
          options: [],
          variants: [
            cart.items[0]!.variant,
            ...(siblingVariant ? [siblingVariant] : []),
          ].map((v) => ({
            id: v.id,
            sku: v.sku,
            netMetalWeight: v.netMetalWeight,
            weightUnit: v.weightUnit,
            isDefault: v.id === variantId,
            optionSelections: v.optionSelections,
            inventory: v.inventory,
          })),
        };
      },
    },
    productVariant: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        findVariant(where.id),
      findFirst: async ({
        where,
      }: {
        where: { id: string; isActive?: boolean; productId?: string };
      }) => {
        const v = findVariant(where.id);
        if (!v || (where.productId && where.productId !== v.productId))
          return null;
        return where.isActive &&
          (!v.isActive ||
            v.product.status !== 'ACTIVE' ||
            v.product.category.status !== 'ACTIVE')
          ? null
          : v;
      },
    },
    cartItem: {
      findUnique: async ({
        where,
      }: {
        where: { cartId_variantId: { variantId: string } };
      }) =>
        cart.items.find(
          (item) => item.variant.id === where.cartId_variantId.variantId,
        ),
      findFirst: async ({ where }: { where: { publicId: string } }) =>
        cart.items.find((item) => item.publicId === where.publicId),
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { quantity: number };
      }) => {
        cart.items.find((item) => item.id === where.id)!.quantity =
          data.quantity;
      },
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    productMakingChargeRule: {
      findUnique: async () => cart.items[0]!.variant.product.makingChargeRule,
      upsert: vi.fn(
        async ({
          update,
        }: {
          update: { method: string; chargeValue: string };
        }) => {
          const v = cart.items[0]!.variant;
          v.product.makingChargeRule = {
            ...v.product.makingChargeRule,
            ...update,
            chargeValue: new Prisma.Decimal(update.chargeValue),
            updatedAt: new Date('2026-02-01'),
          };
          return v.product.makingChargeRule;
        },
      ),
    },
    variantPriceComponent: { findMany: async () => [] },
    variantPricing: {
      upsert: vi.fn(
        async ({
          where,
          update,
        }: {
          where: { variantId: string };
          update: {
            pricingMode: string;
            fixedSellingPrice: Prisma.Decimal | null;
          };
        }) => {
          const variant = findVariant(where.variantId)!;
          variant.pricing = { ...variant.pricing, ...update };
          return variant.pricing;
        },
      ),
    },
    order: { create: vi.fn() },
  };
  const prisma = {
    ...tx,
    $transaction: async (work: (client: typeof tx) => unknown) => work(tx),
  } as unknown as PrismaService;
  const config = {
    getOrThrow: (key: string) =>
      ({
        CART_TTL_DAYS: 30,
        CART_MAX_ITEM_QUANTITY: 100,
        NODE_ENV: 'test',
        CORS_ORIGINS: 'http://localhost:3000',
      })[key],
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const pricing = new PricingService(prisma);
  const carts = new CartService(
    prisma,
    pricing,
    new CartTokenService(),
    config,
  );
  const acknowledgements = {
    issue: async () => ({
      token: 'A'.repeat(43),
      expiresAt: '2099-01-01T00:00:00.000Z',
    }),
    matches: async () => false,
  };
  const inventory = { reserveInTransaction: vi.fn() };

  beforeAll(async () => {
    const checkout = new CheckoutService(
      prisma,
      carts,
      pricing,
      inventory as unknown as InventoryService,
      acknowledgements as unknown as CheckoutPriceAcknowledgementService,
      config,
    );
    adminPricing = new AdminPricingService(prisma, pricing, {
      recordWith: vi.fn(),
    } as unknown as AuditService);
    const module = await Test.createTestingModule({
      controllers: [
        CartController,
        CustomerCartController,
        CheckoutController,
        CustomerCheckoutController,
      ],
      providers: [
        CustomerAuthGuard,
        { provide: CartService, useValue: carts },
        { provide: CheckoutService, useValue: checkout },
        { provide: ConfigService, useValue: config },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate: async (req: {
              headers: { authorization?: string };
            }) => {
              if (req.headers.authorization !== 'Bearer customer')
                throw new UnauthorizedException();
              return { subjectType: 'CUSTOMER', customerId };
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    configureApplication(app);
    await app.init();
  });
  beforeEach(() => {
    cart = storedCart();
    siblingVariant = undefined;
    vi.clearAllMocks();
  });
  afterAll(async () => {
    await app?.close();
  });

  function noInternals(body: unknown) {
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      for (const [key, nested] of Object.entries(value)) {
        expect([
          'breakdown',
          'pricingBreakdown',
          'reason',
          'pricingMode',
          'fixedSellingPrice',
          'metalRateId',
          'metalRateAmount',
          'metalRateBasisWeight',
          'metalRateBasisUnit',
          'metalValue',
          'makingCharge',
          'makingChargeRule',
          'components',
          'metadata',
          'debug',
        ]).not.toContain(key);
        visit(nested);
      }
    };
    visit(body);
  }
  function http(owner: string, method: 'get' | 'post' | 'patch', path: string) {
    return request(app.getHttpServer())
      [method](`/api/v1/${owner === 'customer' ? 'customer/' : ''}${path}`)
      .set('x-cart-token', token)
      .set('Authorization', 'Bearer customer');
  }

  describe.each(['guest', 'customer'])('%s', (owner) => {
    it.each(['DRAFT', 'ARCHIVED', 'INACTIVE_VARIANT'])(
      'withdraws %s from serialized carts and checkout',
      async (state) => {
        const added = await http(owner, 'post', 'cart/items')
          .send({ variantId, quantity: 1 })
          .expect(200);
        expect(added.body).toMatchObject({
          subtotal: '550.00',
          items: [
            {
              quantity: 2,
              product: { name: 'Public ring' },
              pricing: { unitPrice: '275.00' },
            },
          ],
        });
        noInternals(added.body);
        const variant = cart.items[0]!.variant;
        if (state === 'INACTIVE_VARIANT') variant.isActive = false;
        else variant.product.status = state;
        variant.product.name = 'PRIVATE REVISION';
        variant.product.slug = 'private-revision';
        variant.sku = 'PRIVATE-SKU';
        variant.product.media[0]!.altText = 'PRIVATE IMAGE';
        variant.product.makingChargeRule.chargeValue = new Prisma.Decimal(
          '999',
        );
        query.mockClear();
        const itemPath = `cart/items/${cart.items[0]!.publicId}`;
        const read = await http(owner, 'get', 'cart').expect(200);
        const preview = await http(owner, 'post', 'checkout/preview')
          .send(contact)
          .expect(200);
        for (const response of [read, preview]) {
          expect(response.body).toMatchObject({
            subtotal: null,
            pricingComplete: false,
            items: [
              {
                quantity: 2,
                product: null,
                variant: null,
                fulfilmentType: null,
                pricing: { status: 'UNAVAILABLE', unitPrice: null },
                lineTotal: null,
                availability: {
                  status: 'UNAVAILABLE',
                  availableQuantity: null,
                },
              },
            ],
          });
          expect(JSON.stringify(response.body)).not.toMatch(
            /PRIVATE|private-revision/,
          );
          expect(JSON.stringify(response.body)).not.toContain('2747.50');
          noInternals(response.body);
        }
        expect(
          query.mock.calls.some(([sql]) =>
            sql.strings?.join('').includes('FROM "MetalRate"'),
          ),
        ).toBe(false);
        await http(owner, 'patch', itemPath).send({ quantity: 3 }).expect(404);
        await http(owner, 'post', 'cart/items')
          .send({ variantId, quantity: 1 })
          .expect(404);
        const confirmation = await http(owner, 'post', 'checkout/confirm')
          .set('Idempotency-Key', randomUUID())
          .send({ ...contact, priceAcknowledgementToken: 'A'.repeat(43) })
          .expect(409);
        expect(confirmation.body.code).toBe(
          state === 'INACTIVE_VARIANT'
            ? 'VARIANT_UNAVAILABLE'
            : 'PRODUCT_UNAVAILABLE',
        );
        noInternals(confirmation.body);
        expect(tx.order.create).not.toHaveBeenCalled();
        expect(tx.cartItem.deleteMany).not.toHaveBeenCalled();
        expect(inventory.reserveInTransaction).not.toHaveBeenCalled();
      },
    );

    it('sanitizes quantity updates, preview and nested price-change responses without changing prices', async () => {
      const updated = await http(
        owner,
        'patch',
        `cart/items/${cart.items[0]!.publicId}`,
      )
        .send({ quantity: 3 })
        .expect(200);
      expect(updated.body.subtotal).toBe('825.00');
      const preview = await http(owner, 'post', 'checkout/preview')
        .send(contact)
        .expect(200);
      expect(preview.body).toMatchObject({ total: '825.00', canConfirm: true });
      const changed = await http(owner, 'post', 'checkout/confirm')
        .set('Idempotency-Key', randomUUID())
        .send({ ...contact, priceAcknowledgementToken: 'A'.repeat(43) })
        .expect(409);
      expect(changed.body).toMatchObject({
        code: 'PRICE_CHANGED',
        latestPricing: {
          total: '825.00',
          items: [{ pricing: { unitPrice: '275.00' } }],
        },
      });
      for (const response of [updated, preview, changed])
        noInternals(response.body);
    });

    it('keeps withdrawn lines redacted when another active line is added or updated', async () => {
      const withdrawn = cart.items[0]!;
      withdrawn.variant.product.status = 'DRAFT';
      withdrawn.variant.product.name = 'PRIVATE REVISION';
      const active = storedCart().items[0]!;
      active.variant.id = randomUUID();
      active.variantId = active.variant.id;
      active.variant.productId = randomUUID();
      cart.items.push(active);
      const added = await http(owner, 'post', 'cart/items')
        .send({ variantId: active.variant.id, quantity: 1 })
        .expect(200);
      const updated = await http(
        owner,
        'patch',
        `cart/items/${active.publicId}`,
      )
        .send({ quantity: 3 })
        .expect(200);
      for (const response of [added, updated]) {
        expect(response.body).toMatchObject({
          subtotal: null,
          validForCheckoutHandoff: false,
          items: [
            {
              itemId: withdrawn.publicId,
              quantity: 1,
              product: null,
              variant: null,
              pricing: { status: 'UNAVAILABLE', unitPrice: null },
            },
            {
              itemId: active.publicId,
              product: { name: 'Public ring' },
              pricing: { unitPrice: '275.00' },
            },
          ],
        });
        expect(JSON.stringify(response.body)).not.toContain('PRIVATE REVISION');
        noInternals(response.body);
      }
      expect(tx.cartItem.deleteMany).not.toHaveBeenCalled();
    });
  });

  it('rejects unauthenticated customer access using the real guard', async () => {
    await request(app.getHttpServer()).get('/api/v1/customer/cart').expect(401);
  });

  it('reflects saved shared rules through the real engine and prevents stale saves without variant interference', async () => {
    siblingVariant = {
      ...cart.items[0]!.variant,
      id: randomUUID(),
      sku: 'SIBLING-SKU',
      pricing: { ...cart.items[0]!.variant.pricing, id: randomUUID() },
    };
    const first = await adminPricing.get(productId, variantId);
    const sibling = await adminPricing.get(productId, siblingVariant.id);
    await adminPricing.saveMakingCharges(
      productId,
      variantId,
      {
        method: 'PER_GRAM',
        chargeValue: '20.123456',
        expectedMakingChargeVersion: first.makingChargeVersion,
      },
      actor,
    );
    const read = await http('guest', 'get', 'cart').expect(200);
    expect(read.body.items[0].pricing.unitPrice).toBe('300.31');
    noInternals(read.body);
    const catalogue = new PublicCatalogueService(
      prisma,
      pricing,
      new MemoryImages(),
    );
    const publicProduct = await catalogue.detail('public-ring');
    expect(publicProduct.variants.map((v) => v.price.unitPrice)).toEqual([
      '300.31',
      '300.31',
    ]);
    noInternals(publicProduct);
    await expect(
      adminPricing.saveMakingCharges(
        productId,
        siblingVariant.id,
        {
          method: 'PER_GRAM',
          chargeValue: '10',
          expectedMakingChargeVersion: sibling.makingChargeVersion,
        },
        actor,
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'MAKING_CHARGE_CONFLICT' },
    });
    await adminPricing.configure(
      productId,
      siblingVariant.id,
      { pricingMode: 'FIXED', fixedSellingPrice: '1234.5678' },
      actor,
    );
    expect(
      cart.items[0]!.variant.product.makingChargeRule.chargeValue.toFixed(6),
    ).toBe('20.123456');
    expect(tx.productMakingChargeRule.upsert).toHaveBeenCalledOnce();
    expect(
      (await http('guest', 'get', 'cart').expect(200)).body.items[0].pricing
        .unitPrice,
    ).toBe('300.31');
    expect(
      (await catalogue.detail('public-ring')).variants.map(
        (v) => v.price.unitPrice,
      ),
    ).toEqual(['300.31', '1234.57']);
    expect(
      (await adminPricing.preview(productId, siblingVariant.id)).breakdown,
    ).toMatchObject({ fixedSellingPrice: '1234.57' });
  });
});
