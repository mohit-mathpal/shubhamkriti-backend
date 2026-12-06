import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { configureApplication } from '../src/app.setup.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  AccessGuardService,
  CustomerAuthGuard,
} from '../src/features/auth/auth.guards.js';
import { CartController } from '../src/features/cart/cart.controller.js';
import { CustomerCartController } from '../src/features/cart/customer-cart.controller.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CheckoutController } from '../src/features/checkout/checkout.controller.js';
import { CustomerCheckoutController } from '../src/features/checkout/customer-checkout.controller.js';
import { CheckoutService } from '../src/features/checkout/checkout.service.js';
import { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';

// Real controllers, service projections and pricing engine. Persistence is an
// in-memory boundary double; the separate integration suites use PostgreSQL.
describe('Public commerce serialized response boundary', () => {
  let app: NestExpressApplication;
  const token = new CartTokenService().generate();
  const identity = {
    id: randomUUID(),
    publicId: randomUUID(),
    customerId: null,
    status: 'ACTIVE',
    expiresAt: new Date('2099-01-01'),
  };
  const itemId = randomUUID();
  const variantId = randomUUID();
  const productId = randomUUID();
  const stored = {
    ...identity,
    items: [
      {
        id: randomUUID(),
        publicId: itemId,
        quantity: 2,
        variant: {
          id: variantId,
          productId,
          sku: 'PRIVATE-SKU',
          isActive: true,
          netMetalWeight: new Prisma.Decimal(2),
          weightUnit: 'GRAM',
          inventory: { quantityOnHand: 10, quantityReserved: 0 },
          optionSelections: [],
          pricing: {
            pricingMode: 'FIXED',
            fixedSellingPrice: new Prisma.Decimal('1234.5678'),
          },
          priceComponents: [],
          product: {
            id: randomUUID(),
            name: 'Private product',
            slug: 'private-product',
            status: 'ACTIVE',
            metalCategory: 'SILVER',
            fulfilmentType: 'READY_TO_SHIP',
            category: { status: 'ACTIVE' },
            variants: [{ id: variantId }],
            media: [],
            makingChargeRule: null,
          },
        },
      },
    ],
  };
  const db = {
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(db)),
    $queryRaw: vi.fn().mockResolvedValue([identity]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    cart: { findUnique: vi.fn().mockResolvedValue(stored) },
    cartItem: {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi
        .fn()
        .mockResolvedValue({ id: 'internal-item', variantId, quantity: 2 }),
      create: vi.fn(),
      update: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    productVariant: {
      findUnique: vi
        .fn()
        .mockImplementation(async () => stored.items[0]!.variant),
      findFirst: vi.fn().mockImplementation(async () => {
        const v = stored.items[0]!.variant;
        return v.isActive && v.product.status === 'ACTIVE' ? v : null;
      }),
    },
  };
  const pickup = {
    fulfilmentMethod: 'SHOWROOM_PICKUP',
    contact: { recipientName: 'Customer', phone: '+919876543210' },
  };
  const acknowledgements = {
    issue: vi.fn().mockResolvedValue({
      token: 'A'.repeat(43),
      expiresAt: '2099-01-01T00:00:00.000Z',
    }),
    matches: vi.fn().mockResolvedValue(false),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        CartController,
        CustomerCartController,
        CheckoutController,
        CustomerCheckoutController,
      ],
      providers: [
        CartService,
        CartTokenService,
        PricingService,
        CheckoutService,
        CustomerAuthGuard,
        { provide: PrismaService, useValue: db },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) =>
              ({
                CART_TTL_DAYS: 30,
                CART_MAX_ITEM_QUANTITY: 10,
                CORS_ORIGINS: 'http://localhost:3000',
                NODE_ENV: 'test',
              })[key],
          },
        },
        {
          provide: CheckoutPriceAcknowledgementService,
          useValue: acknowledgements,
        },
        {
          provide: InventoryService,
          useValue: { reserveInTransaction: vi.fn() },
        },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate: (req: { headers: { authorization?: string } }) => {
              if (req.headers.authorization !== 'Bearer customer')
                throw new UnauthorizedException();
              return {
                subjectId: 'account',
                subjectType: 'CUSTOMER',
                sessionId: 'session',
                customerId: randomUUID(),
                permissions: new Set(),
              };
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    configureApplication(app);
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
    stored.items[0]!.variant.product.status = 'ACTIVE';
    stored.items[0]!.variant.isActive = true;
  });

  function noInternal(body: unknown) {
    const wire = JSON.stringify(body);
    for (const key of [
      'breakdown',
      'pricingBreakdown',
      'reason',
      'metalRateId',
      'metalRateAmount',
      'makingCharge',
      'components',
      'pricingMode',
      'fixedSellingPrice',
      'metadata',
    ])
      expect(wire).not.toContain(`"${key}"`);
  }
  function noWithdrawn(body: unknown) {
    noInternal(body);
    const wire = JSON.stringify(body);
    for (const value of [
      'Private product',
      'private-product',
      'PRIVATE-SKU',
      '1234.57',
      '2469.14',
    ])
      expect(wire).not.toContain(value);
  }

  describe.each(['guest', 'customer'])('%s API', (owner) => {
    const cartPath =
      owner === 'guest' ? '/api/v1/cart' : '/api/v1/customer/cart';
    const checkoutPath =
      owner === 'guest' ? '/api/v1/checkout' : '/api/v1/customer/checkout';
    const headers = { 'X-Cart-Token': token, Authorization: 'Bearer customer' };

    it('keeps active cart retrieval, addition, update, removal and preview prices unchanged and sanitized', async () => {
      for (const [method, suffix, body] of [
        ['get', '', undefined],
        ['post', '/items', { variantId, quantity: 1 }],
        ['patch', `/items/${itemId}`, { quantity: 2 }],
        ['delete', `/items/${itemId}`, undefined],
      ] as const) {
        const response = await request(app.getHttpServer())
          [method](cartPath + suffix)
          .set(headers)
          .send(body)
          .expect(200)
          .expect('Cache-Control', 'no-store');
        expect(response.body.maxItemQuantity).toBe(10);
        expect(response.body).toMatchObject({
          subtotal: '2469.14',
          items: [
            {
              product: { name: 'Private product' },
              pricing: { status: 'AVAILABLE', unitPrice: '1234.57' },
            },
          ],
        });
        noInternal(response.body);
      }
      const preview = await request(app.getHttpServer())
        .post(`${checkoutPath}/preview`)
        .set(headers)
        .send(pickup)
        .expect(200);
      expect(preview.body).toMatchObject({
        total: '2469.14',
        canConfirm: true,
      });
      noInternal(preview.body);
      const changed = await request(app.getHttpServer())
        .post(`${checkoutPath}/confirm`)
        .set(headers)
        .set('Idempotency-Key', randomUUID())
        .send({ ...pickup, priceAcknowledgementToken: 'A'.repeat(43) })
        .expect(409);
      expect(changed.body).toMatchObject({
        code: 'PRICE_CHANGED',
        latestPricing: { total: '2469.14' },
      });
      noInternal(changed.body);
    });

    it.each(['DRAFT', 'ARCHIVED', 'INACTIVE_VARIANT'])(
      'redacts %s through retrieval, other-item mutation responses, preview and confirmation errors',
      async (status) => {
        if (status === 'INACTIVE_VARIANT')
          stored.items[0]!.variant.isActive = false;
        else stored.items[0]!.variant.product.status = status;
        for (const suffix of ['', `/items/${itemId}`]) {
          const response = suffix
            ? await request(app.getHttpServer())
                .delete(cartPath + suffix)
                .set(headers)
                .expect(200)
            : await request(app.getHttpServer())
                .get(cartPath)
                .set(headers)
                .expect(200);
          expect(response.body).toMatchObject({
            subtotal: null,
            validForCheckoutHandoff: false,
            items: [
              {
                product: null,
                variant: null,
                lineTotal: null,
                pricing: { status: 'UNAVAILABLE', unitPrice: null },
              },
            ],
          });
          noWithdrawn(response.body);
        }
        for (const method of ['post', 'patch'] as const) {
          const response = await request(app.getHttpServer())
            [method](
              cartPath + (method === 'post' ? '/items' : `/items/${itemId}`),
            )
            .set(headers)
            .send(
              method === 'post' ? { variantId, quantity: 1 } : { quantity: 2 },
            )
            .expect(404);
          noWithdrawn(response.body);
        }
        const preview = await request(app.getHttpServer())
          .post(`${checkoutPath}/preview`)
          .set(headers)
          .send(pickup)
          .expect(200);
        expect(preview.body).toMatchObject({ total: null, canConfirm: false });
        noWithdrawn(preview.body);
        const rejected = await request(app.getHttpServer())
          .post(`${checkoutPath}/confirm`)
          .set(headers)
          .set('Idempotency-Key', randomUUID())
          .send({ ...pickup, priceAcknowledgementToken: 'A'.repeat(43) })
          .expect(409);
        expect(rejected.body.code).toBe(
          status === 'INACTIVE_VARIANT'
            ? 'VARIANT_UNAVAILABLE'
            : 'PRODUCT_UNAVAILABLE',
        );
        noWithdrawn(rejected.body);
      },
    );
  });
});
