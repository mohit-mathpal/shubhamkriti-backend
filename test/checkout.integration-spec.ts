import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApplication } from '../src/app.setup.js';
import { CheckoutController } from '../src/features/checkout/checkout.controller.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { applyCompleteCommerceSchema } from './helpers/commerce-schema.js';
import { Client } from 'pg';
import { EnvironmentVariables } from '../src/config/environment.validation.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CartService } from '../src/features/cart/cart.service.js';
import {
  CheckoutService,
  type OrderConfirmationResponse,
} from '../src/features/checkout/checkout.service.js';
import { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import { CheckoutRequestDto } from '../src/features/checkout/dto/checkout-request.dto.js';
import { OrderExpiryService } from '../src/features/checkout/order-expiry.service.js';
import { InventoryExpiryService } from '../src/features/inventory/inventory-expiry.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const pickup = {
  fulfilmentMethod: 'SHOWROOM_PICKUP',
  contact: {
    recipientName: 'Asha Rao',
    email: 'asha@example.com',
    phone: '+919876543210',
  },
} satisfies CheckoutRequestDto;

const delivery = {
  fulfilmentMethod: 'HOME_DELIVERY',
  contact: pickup.contact,
  deliveryAddress: {
    addressLine1: '12 Market Road',
    addressLine2: 'Second Floor',
    landmark: 'Near Metro',
    locality: 'Indiranagar',
    city: 'Bengaluru',
    district: 'Bengaluru Urban',
    state: 'Karnataka',
    postalCode: '560038',
    countryCode: 'IN',
  },
} satisfies CheckoutRequestDto;

interface Services {
  httpCheckout: CheckoutService;
  carts: CartService;
  checkout: {
    preview: CheckoutService['preview'];
    previewCustomer: (
      customerId: string,
      input: CheckoutRequestDto,
    ) => ReturnType<CheckoutService['preview']>;
    confirmCustomer: (
      customerId: string,
      idempotencyKey: string,
      input: CheckoutRequestDto,
    ) => Promise<OrderConfirmationResponse>;
    confirm: (
      guestToken: string,
      idempotencyKey: string,
      input: CheckoutRequestDto,
    ) => Promise<OrderConfirmationResponse>;
    confirmAcknowledged: CheckoutService['confirm'];
  };
  inventory: InventoryService;
  expiry: InventoryExpiryService;
  orderExpiry: OrderExpiryService;
}

interface ProductFixture {
  productId: string;
  variantId: string;
}

let adminClient: Client;
let databaseClient: Client;
let prisma: PrismaClient;
let services: Services;
let disposableDatabaseName: string;
let categoryId: string;

function getLocalAdminUrl(): URL {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value) {
    throw new Error(
      'TEST_POSTGRES_ADMIN_URL is required and must point to a local disposable PostgreSQL 18 server',
    );
  }
  const url = new URL(value);
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !loopbackHosts.has(url.hostname)
  ) {
    throw new Error(
      'Checkout integration tests refuse non-loopback PostgreSQL hosts; Neon and persistent databases are forbidden',
    );
  }
  return url;
}

function quoteIdentifier(identifier: string): string {
  if (!/^[a-z0-9_]+$/u.test(identifier)) {
    throw new Error(`Unsafe generated database identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function serviceSet(
  client: PrismaClient,
  reservationTtlMinutes = 15,
  acknowledgementTtlMinutes = 15,
): Services {
  const prismaService = client as unknown as PrismaService;
  const config = {
    getOrThrow: vi.fn((key: keyof EnvironmentVariables) => {
      if (key === 'CART_TTL_DAYS') return 30;
      if (key === 'CART_MAX_ITEM_QUANTITY') return 10;
      if (key === 'CHECKOUT_RESERVATION_TTL_MINUTES') {
        return reservationTtlMinutes;
      }
      if (key === 'CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES') {
        return acknowledgementTtlMinutes;
      }
      throw new Error(`Unexpected configuration key ${key}`);
    }),
  } as unknown as ConfigService<EnvironmentVariables, true>;
  const pricing = new PricingService(prismaService);
  const inventory = new InventoryService(prismaService);
  const carts = new CartService(
    prismaService,
    pricing,
    new CartTokenService(),
    config,
  );
  const acknowledgements = new CheckoutPriceAcknowledgementService(config);
  const checkoutService = new CheckoutService(
    prismaService,
    carts,
    pricing,
    inventory,
    acknowledgements,
    config,
  );
  const acknowledgementByCart = new Map<string, Promise<string>>();
  return {
    httpCheckout: checkoutService,
    carts,
    inventory,
    checkout: {
      preview: checkoutService.preview.bind(checkoutService),
      previewCustomer: (customerId, input) =>
        checkoutService.preview(undefined, input, customerId),
      confirmCustomer: async (customerId, idempotencyKey, input) => {
        const preview = await checkoutService.preview(
          undefined,
          input,
          customerId,
        );
        const result = await checkoutService.confirm(
          undefined,
          idempotencyKey,
          {
            fulfilmentMethod: input.fulfilmentMethod,
            contact: input.contact,
            deliveryAddress: input.deliveryAddress,
            priceAcknowledgementToken: preview.priceAcknowledgement.token,
          },
          customerId,
        );
        if ('code' in result)
          throw new Error('Customer checkout price changed');
        return result;
      },
      confirm: async (guestToken, idempotencyKey, input) => {
        let acknowledgement = acknowledgementByCart.get(guestToken);
        if (!acknowledgement) {
          acknowledgement = checkoutService
            .preview(guestToken, input)
            .then((preview) => preview.priceAcknowledgement.token);
          acknowledgementByCart.set(guestToken, acknowledgement);
        }
        const result = await checkoutService.confirm(
          guestToken,
          idempotencyKey,
          {
            fulfilmentMethod: input.fulfilmentMethod,
            contact: input.contact,
            deliveryAddress: input.deliveryAddress,
            priceAcknowledgementToken: await acknowledgement,
          },
        );
        if ('code' in result) {
          throw new Error('Fresh checkout preview unexpectedly changed');
        }
        return result;
      },
      confirmAcknowledged: checkoutService.confirm.bind(checkoutService),
    },
    expiry: new InventoryExpiryService(inventory),
    orderExpiry: new OrderExpiryService(prismaService, inventory),
  };
}

async function inTransaction<T>(work: () => Promise<T>): Promise<T> {
  await databaseClient.query('BEGIN');
  try {
    const result = await work();
    await databaseClient.query('COMMIT');
    return result;
  } catch (error) {
    await databaseClient.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function createProduct(
  options: {
    fulfilmentType?: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH';
    fixedPrice?: string;
    dynamic?: boolean;
    stock?: number;
    productName?: string;
  } = {},
): Promise<ProductFixture> {
  const productId = randomUUID();
  const variantId = randomUUID();
  await inTransaction(async () => {
    await databaseClient.query(
      `INSERT INTO "Product" (
        "id", "categoryId", "name", "slug", "description", "metalCategory",
        "fulfilmentType", "status", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, 'Checkout integration product', 'GOLD_18K',
        $5, 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        productId,
        categoryId,
        options.productName ?? 'Checkout Ring',
        `checkout-product-${productId}`,
        options.fulfilmentType ?? 'READY_TO_SHIP',
      ],
    );
    await databaseClient.query(
      `INSERT INTO "ProductVariant" (
        "id", "productId", "sku", "netMetalWeight", "weightUnit",
        "isDefault", "isActive", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, 2.5, 'GRAM', true, true,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [variantId, productId, `CHECKOUT-${variantId}`],
    );
    await databaseClient.query(
      `INSERT INTO "VariantPricing" (
        "id", "variantId", "pricingMode", "currencyCode",
        "fixedSellingPrice", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, 'INR', $4,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        randomUUID(),
        variantId,
        options.dynamic ? 'DYNAMIC' : 'FIXED',
        options.dynamic ? null : (options.fixedPrice ?? '1250.00'),
      ],
    );
    await databaseClient.query(
      `INSERT INTO "ProductMakingChargeRule" (
        "id", "productId", "method", "chargeValue", "currencyCode",
        "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'FIXED_PER_PIECE', 0, 'INR',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [randomUUID(), productId],
    );
  });
  if (options.dynamic) {
    await databaseClient.query(
      `INSERT INTO "MetalRate" (
        "id", "metalCategory", "rateAmount", "currencyCode",
        "basisWeight", "basisUnit", "effectiveAt", "recordedAt"
      ) VALUES ($1, 'GOLD_18K', 1000, 'INR', 1, 'GRAM',
        CURRENT_TIMESTAMP - interval '1 second', CURRENT_TIMESTAMP)`,
      [randomUUID()],
    );
  }
  if (
    (options.fulfilmentType ?? 'READY_TO_SHIP') !== 'MADE_TO_ORDER' &&
    (options.stock ?? 5) > 0
  ) {
    await services.inventory.stockIn(variantId, options.stock ?? 5, {
      referenceType: 'TEST_FIXTURE',
      referenceId: variantId,
    });
  }
  return { productId, variantId };
}

async function guestCartWithItems(
  items: Array<{ variantId: string; quantity: number }>,
  targetServices = services,
) {
  const created = await targetServices.carts.createGuestCart();
  let currentCart = created.cart;
  for (const item of items) {
    currentCart = await targetServices.carts.addItem(
      created.guestToken,
      item.variantId,
      item.quantity,
    );
  }
  return { guestToken: created.guestToken, cart: currentCart };
}

async function counts() {
  const result = await databaseClient.query<{
    orders: number;
    reservations: number;
  }>(`SELECT
      (SELECT count(*)::int FROM "Order") AS orders,
      (SELECT count(*)::int FROM "InventoryReservation") AS reservations`);
  return result.rows[0]!;
}

beforeAll(async () => {
  const adminUrl = getLocalAdminUrl();
  disposableDatabaseName = `shubhamkriti_checkout_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  const version = await adminClient.query<{ version: number }>(
    `SELECT current_setting('server_version_num')::int / 10000 AS version`,
  );
  if (version.rows[0]!.version !== 18) {
    throw new Error('Checkout integration tests require PostgreSQL 18');
  }
  await adminClient.query(
    `CREATE DATABASE ${quoteIdentifier(disposableDatabaseName)}`,
  );

  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${disposableDatabaseName}`;
  databaseClient = new Client({ connectionString: databaseUrl.toString() });
  await databaseClient.connect();
  await applyCompleteCommerceSchema(databaseClient, disposableDatabaseName);

  const adapter = new PrismaPg({ connectionString: databaseUrl.toString() });
  prisma = new PrismaClient({ adapter });
  await prisma.$connect();
  services = serviceSet(prisma);
  categoryId = randomUUID();
  await databaseClient.query(
    `INSERT INTO "Category" (
      "id", "name", "slug", "description", "status", "createdAt", "updatedAt"
    ) VALUES ($1, 'Checkout', $2, 'Checkout test category', 'ACTIVE',
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [categoryId, `checkout-${categoryId}`],
  );
}, 120_000);

afterEach(async () => {
  await databaseClient.query(
    `DROP TRIGGER IF EXISTS "test_fail_second_order_reservation_trg" ON "InventoryReservation"`,
  );
  await databaseClient.query(
    `DROP FUNCTION IF EXISTS "test_fail_second_order_reservation"()`,
  );
  await databaseClient.query(
    `DROP TRIGGER IF EXISTS "test_fail_order_expiry_movement_trg" ON "InventoryMovement"`,
  );
  await databaseClient.query(
    `DROP FUNCTION IF EXISTS "test_fail_order_expiry_movement"()`,
  );
});

afterAll(async () => {
  await prisma?.$disconnect().catch(() => undefined);
  await databaseClient?.end().catch(() => undefined);
  if (adminClient && disposableDatabaseName) {
    await adminClient
      .query(
        `DROP DATABASE IF EXISTS ${quoteIdentifier(disposableDatabaseName)} WITH (FORCE)`,
      )
      .catch(() => undefined);
  }
  await adminClient?.end().catch(() => undefined);
});

describe('checkout HTTP validation against PostgreSQL', () => {
  let app: NestExpressApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CheckoutController],
      providers: [
        { provide: CheckoutService, useValue: services.httpCheckout },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: (key: string) => {
              if (key === 'CORS_ORIGINS') return 'http://localhost:3000';
              if (key === 'NODE_ENV') return 'test';
              throw new Error(`Unexpected key ${key}`);
            },
          },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>({
      logger: false,
    });
    configureApplication(app);
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });

  const cases: Array<readonly [string, Record<string, unknown>, string]> = [
    [
      'missing contact',
      { fulfilmentMethod: 'SHOWROOM_PICKUP' },
      'INVALID_CONTACT',
    ],
    ...[
      null,
      [],
      [pickup.contact],
      'invalid',
      {},
      { ...pickup.contact, recipientName: null },
      { ...pickup.contact, phone: null },
      { ...pickup.contact, email: null },
      { ...pickup.contact, recipientName: '' },
    ].map(
      (contact) =>
        [
          'malformed contact',
          { ...pickup, contact },
          'INVALID_CONTACT',
        ] as const,
    ),
    ...[
      undefined,
      null,
      [],
      [delivery.deliveryAddress],
      'invalid',
      {},
      { ...delivery.deliveryAddress, countryCode: null },
      { ...delivery.deliveryAddress, addressLine2: null },
      { ...delivery.deliveryAddress, landmark: null },
      { ...delivery.deliveryAddress, district: null },
    ].map(
      (deliveryAddress) =>
        [
          'malformed address',
          { ...delivery, deliveryAddress },
          'INVALID_ADDRESS',
        ] as const,
    ),
  ];

  it.each(cases)(
    'rejects %s %# with a stable 400 response and no cart/order writes',
    async (_label, input, code) => {
      const product = await createProduct({ stock: 2 });
      const guest = await guestCartWithItems([
        { variantId: product.variantId, quantity: 1 },
      ]);
      const before = await prisma.cart.findUniqueOrThrow({
        where: { publicId: guest.cart.cartId },
        include: { items: true },
      });
      const response = await request(app.getHttpServer())
        .post('/api/v1/checkout/preview')
        .set('X-Cart-Token', guest.guestToken)
        .send(input)
        .expect(400);
      expect(response.body).toMatchObject({
        code,
        message: expect.any(String),
      });
      expect(
        await prisma.cart.findUniqueOrThrow({
          where: { id: before.id },
          include: { items: true },
        }),
      ).toEqual(before);
      expect(await prisma.order.count({ where: { cartId: before.id } })).toBe(
        0,
      );
      expect(
        await prisma.checkoutPriceAcknowledgement.count({
          where: { cartId: before.id },
        }),
      ).toBe(0);
    },
  );

  it.each([pickup, delivery])(
    'previews valid HTTP checkout details without inventory reservations %#',
    async (input) => {
      const product = await createProduct({ stock: 2 });
      const guest = await guestCartWithItems([
        { variantId: product.variantId, quantity: 1 },
      ]);
      const response = await request(app.getHttpServer())
        .post('/api/v1/checkout/preview')
        .set('X-Cart-Token', guest.guestToken)
        .send(input)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(response.body).toMatchObject({
        canConfirm: true,
        fulfilmentMethod: input.fulfilmentMethod,
      });
      expect(
        await prisma.inventory.findUniqueOrThrow({
          where: { variantId: product.variantId },
        }),
      ).toMatchObject({ quantityOnHand: 2, quantityReserved: 0 });
    },
  );
});

describe('checkout PostgreSQL integration', () => {
  it('rejects a cart read when checkout commits between identity lookup and projection', async () => {
    const product = await createProduct({ stock: 2 });
    const guest = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    // Interleave a real checkout immediately before the reader starts its projection transaction.
    const transaction = prisma.$transaction.bind(prisma);
    const spy = vi
      .spyOn(prisma, '$transaction')
      .mockImplementationOnce(
        async (...args: Parameters<typeof prisma.$transaction>) => {
          spy.mockRestore();
          await services.checkout.confirm(
            guest.guestToken,
            randomUUID(),
            pickup,
          );
          return transaction(...args);
        },
      );
    try {
      await expect(
        services.carts.getGuestCart(guest.guestToken),
      ).rejects.toThrow(/not found|expired/i);
    } finally {
      spy.mockRestore();
    }
  });

  it('rechecks adjusted stock in subsequent cart and checkout reads and protects the resulting order reservation', async () => {
    const p = await createProduct({ stock: 2 });
    const guest = await guestCartWithItems([
      { variantId: p.variantId, quantity: 2 },
    ]);
    const actor = randomUUID();
    await services.inventory.adjustStock(
      p.variantId,
      {
        operation: 'DEDUCT',
        quantity: 1,
        reason: 'Physical count shortage',
      },
      actor,
    );
    const cart = await services.carts.getGuestCart(guest.guestToken);
    expect(cart.items[0]!.availability).toMatchObject({
      status: 'INSUFFICIENT_STOCK',
      availableQuantity: 1,
      stockCheckApplied: true,
    });
    const shortage = await services.checkout.preview(guest.guestToken, pickup);
    expect(shortage.canConfirm).toBe(false);
    expect(shortage.items[0]!.availability).toMatchObject({
      status: 'INSUFFICIENT_STOCK',
      availableQuantity: 1,
    });
    await services.inventory.adjustStock(
      p.variantId,
      {
        operation: 'ADD',
        quantity: 2,
        reason: 'Replacement pieces received',
      },
      actor,
    );
    const restored = await services.carts.getGuestCart(guest.guestToken);
    expect(restored.items[0]!.availability).toMatchObject({
      status: 'AVAILABLE',
      availableQuantity: 3,
    });
    const preview = await services.checkout.preview(guest.guestToken, pickup);
    expect(preview.canConfirm).toBe(true);
    expect(preview.items[0]!.availability.availableQuantity).toBe(3);
    const order = await services.checkout.confirm(
      guest.guestToken,
      randomUUID(),
      pickup,
    );
    expect(order).toMatchObject({
      orderStatus: 'AWAITING_PAYMENT',
      paymentStatus: 'UNPAID',
    });
    await expect(
      services.inventory.adjustStock(
        p.variantId,
        {
          operation: 'DEDUCT',
          quantity: 2,
          reason: 'Must not consume reserved stock',
        },
        actor,
      ),
    ).rejects.toThrow(/insufficient available/i);
    await services.inventory.adjustStock(
      p.variantId,
      {
        operation: 'DEDUCT',
        quantity: 1,
        reason: 'Only unreserved stock removed',
      },
      actor,
    );
    expect(await services.inventory.getBalance(p.variantId)).toMatchObject({
      quantityOnHand: 2,
      quantityReserved: 2,
      availableQuantity: 0,
    });
    const linked = await databaseClient.query<{
      variantId: string;
      quantity: number;
      status: string;
      orderStatus: string;
    }>(
      `SELECT oi."variantId", r."quantity", r."status", o."status" AS "orderStatus"
          FROM "InventoryReservation" r
          JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
          JOIN "Order" o ON o."id" = oi."orderId"
         WHERE oi."variantId" = $1`,
      [p.variantId],
    );
    expect(linked.rows).toEqual([
      {
        variantId: p.variantId,
        quantity: 2,
        status: 'ACTIVE',
        orderStatus: 'AWAITING_PAYMENT',
      },
    ]);
  });

  it.each(['DRAFT', 'ARCHIVED'] as const)(
    'redacts existing %s cart lines in preview and refuses checkout without order or reservation writes',
    async (status) => {
      const p = await createProduct({ stock: 2 });
      const guest = await guestCartWithItems([
        { variantId: p.variantId, quantity: 1 },
      ]);
      await prisma.product.update({
        where: { id: p.productId },
        data: { status },
      });
      const preview = await services.checkout.preview(guest.guestToken, pickup);
      expect(preview).toMatchObject({
        subtotal: null,
        total: null,
        canConfirm: false,
        items: [
          {
            product: null,
            variant: null,
            pricing: { status: 'UNAVAILABLE', unitPrice: null },
            lineTotal: null,
          },
        ],
      });
      await expect(
        services.checkout.confirmAcknowledged(guest.guestToken, randomUUID(), {
          ...pickup,
          priceAcknowledgementToken: preview.priceAcknowledgement.token,
        }),
      ).rejects.toMatchObject({ response: { code: 'PRODUCT_UNAVAILABLE' } });
      expect(
        await prisma.order.count({
          where: { cart: { publicId: guest.cart.cartId } },
        }),
      ).toBe(0);
      expect(
        await prisma.inventoryReservation.count({
          where: { inventory: { variantId: p.variantId } },
        }),
      ).toBe(0);
      for (const internal of ['breakdown', 'reason', 'metalRateId'])
        expect(JSON.stringify(preview)).not.toContain(internal);
    },
  );
  it('derives authenticated order ownership from the locked customer cart', async () => {
    const customerId = randomUUID();
    await databaseClient.query(
      `INSERT INTO "Customer" (
        "id", "firstName", "lastName", "status", "createdAt", "updatedAt"
      ) VALUES ($1, 'Authenticated', 'Customer', 'ACTIVE', CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP)`,
      [customerId],
    );
    const product = await createProduct({ stock: 2 });
    await services.carts.createCustomerCart(customerId);
    await services.carts.addCustomerItem(customerId, product.variantId, 1);
    const order = await services.checkout.confirmCustomer(
      customerId,
      randomUUID(),
      pickup,
    );
    const stored = await prisma.order.findUniqueOrThrow({
      where: { publicId: order.orderId },
      select: { customerId: true },
    });
    expect(stored.customerId).toBe(customerId);
  });

  it('supports two authenticated checkout lifecycles without changing history', async () => {
    const customer = await prisma.customer.create({
      data: { firstName: 'Repeat', lastName: 'Buyer' },
    });
    const product = await createProduct({ stock: 4 });

    const firstCart = await services.carts.createCustomerCart(customer.id);
    await services.carts.addCustomerItem(customer.id, product.variantId, 1);
    const firstOrder = await services.checkout.confirmCustomer(
      customer.id,
      randomUUID(),
      pickup,
    );

    const secondCart = await services.carts.createCustomerCart(customer.id);
    expect(secondCart.cartId).not.toBe(firstCart.cartId);
    await services.carts.addCustomerItem(customer.id, product.variantId, 1);
    const secondOrder = await services.checkout.confirmCustomer(
      customer.id,
      randomUUID(),
      pickup,
    );

    const history = await prisma.cart.findMany({
      where: { customerId: customer.id },
      include: { order: true },
      orderBy: { createdAt: 'asc' },
    });
    expect(history).toHaveLength(2);
    expect(history.every(({ status }) => status === 'CHECKED_OUT')).toBe(true);
    expect(history.map(({ order }) => order?.publicId)).toEqual([
      firstOrder.orderId,
      secondOrder.orderId,
    ]);
    expect(
      await prisma.order.count({ where: { customerId: customer.id } }),
    ).toBe(2);
  });

  it('creates one unpaid order, immutable snapshots, reservation and movement without changing on-hand stock', async () => {
    const product = await createProduct({ stock: 5 });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 2 },
    ]);
    const result = await services.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      delivery,
    );
    expect(result).toMatchObject({
      orderStatus: 'AWAITING_PAYMENT',
      paymentStatus: 'UNPAID',
      fulfilmentMethod: 'HOME_DELIVERY',
      subtotal: '2500.00',
      total: '2500.00',
      deliveryAddress: { postalCode: '560038' },
    });
    expect(result.items[0]).toMatchObject({
      productName: 'Checkout Ring',
      quantity: 2,
      unitPrice: '1250.00',
      lineTotal: '2500.00',
    });
    expect(result.items[0]).not.toHaveProperty('reservationId');

    const state = await databaseClient.query<{
      quantityOnHand: number;
      quantityReserved: number;
      status: string;
      cartStatus: string;
      movements: number;
      orderItemId: string;
    }>(
      `SELECT i."quantityOnHand", i."quantityReserved", r."status",
              c."status" AS "cartStatus", r."orderItemId",
              (SELECT count(*)::int FROM "InventoryMovement" m
                WHERE m."movementType" = 'RESERVATION'
                  AND m."referenceId" = r."id"::text) AS movements
         FROM "Inventory" i
         JOIN "InventoryReservation" r ON r."inventoryId" = i."id"
         JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
         JOIN "Order" o ON o."id" = oi."orderId"
         JOIN "Cart" c ON c."id" = o."cartId"
        WHERE i."variantId" = $1`,
      [product.variantId],
    );
    expect(state.rows[0]).toMatchObject({
      quantityOnHand: 5,
      quantityReserved: 2,
      status: 'ACTIVE',
      cartStatus: 'CHECKED_OUT',
      movements: 1,
    });
    expect(state.rows[0]!.orderItemId).toBeTruthy();
  });

  it('checks out made-to-order items without inventing inventory reservations', async () => {
    const product = await createProduct({ fulfilmentType: 'MADE_TO_ORDER' });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 2 },
    ]);
    const before = await counts();
    const order = await services.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    const after = await counts();
    expect(order.reservationExpiresAt).toBeNull();
    expect(after.orders).toBe(before.orders + 1);
    expect(after.reservations).toBe(before.reservations);
  });

  it('rolls back the order and every reservation when a later reservation fails', async () => {
    const first = await createProduct({ stock: 2 });
    const second = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems([
      { variantId: first.variantId, quantity: 1 },
      { variantId: second.variantId, quantity: 1 },
    ]);
    const before = await counts();
    await databaseClient.query(`
      CREATE FUNCTION "test_fail_second_order_reservation"()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."referenceType" = 'ORDER'
           AND EXISTS (
             SELECT 1 FROM "InventoryReservation"
              WHERE "referenceType" = 'ORDER'
                AND "referenceId" = NEW."referenceId"
           ) THEN
          RAISE EXCEPTION 'injected second reservation failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER "test_fail_second_order_reservation_trg"
      BEFORE INSERT ON "InventoryReservation" FOR EACH ROW
      EXECUTE FUNCTION "test_fail_second_order_reservation"();
    `);

    await expect(
      services.checkout.confirm(cart.guestToken, randomUUID(), pickup),
    ).rejects.toThrow(/injected second reservation failure/u);
    expect(await counts()).toEqual(before);
    const balances = await databaseClient.query<{ quantityReserved: number }>(
      `SELECT "quantityReserved" FROM "Inventory"
        WHERE "variantId" IN ($1, $2) ORDER BY "variantId"`,
      [first.variantId, second.variantId],
    );
    expect(balances.rows).toEqual([
      { quantityReserved: 0 },
      { quantityReserved: 0 },
    ]);
    await expect(
      services.carts.getGuestCart(cart.guestToken),
    ).resolves.toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ quantity: 1 })]),
    });
  });

  it('allows exactly one of two carts to reserve the final unit', async () => {
    const product = await createProduct({ stock: 1 });
    const firstCart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const secondCart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const results = await Promise.allSettled([
      services.checkout.confirm(firstCart.guestToken, randomUUID(), pickup),
      services.checkout.confirm(secondCart.guestToken, randomUUID(), pickup),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    const balance = await services.inventory.getBalance(product.variantId);
    expect(balance).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 1,
      availableQuantity: 0,
    });
  });

  it('coalesces concurrent same-cart confirmation into one order', async () => {
    const product = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const key = randomUUID();
    const results = await Promise.all([
      services.checkout.confirm(cart.guestToken, key, pickup),
      services.checkout.confirm(cart.guestToken, key, pickup),
    ]);
    expect(results[0]!.orderId).toBe(results[1]!.orderId);
    const orderCount = await databaseClient.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "Order" WHERE "cartId" = (
        SELECT "id" FROM "Cart" WHERE "publicId" = $1
      )`,
      [cart.cart.cartId],
    );
    expect(orderCount.rows[0]!.count).toBe(1);
  });

  it('returns the original order on retry and conflicts on a changed payload', async () => {
    const product = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const key = randomUUID();
    const original = await services.checkout.confirm(
      cart.guestToken,
      key,
      pickup,
    );
    await expect(
      services.checkout.confirm(cart.guestToken, key, pickup),
    ).resolves.toMatchObject({ orderId: original.orderId });
    await expect(
      services.checkout.confirm(cart.guestToken, key, delivery),
    ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_CONFLICT' } });
  });

  it('requires review after fixed pricing changes and accepts the fresh acknowledgement', async () => {
    const product = await createProduct({ stock: 3, fixedPrice: '1000.10' });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const preview = await services.checkout.preview(cart.guestToken, pickup);
    const before = await counts();
    await databaseClient.query(
      `UPDATE "VariantPricing" SET "fixedSellingPrice" = 1000.20,
        "updatedAt" = CURRENT_TIMESTAMP WHERE "variantId" = $1`,
      [product.variantId],
    );

    const changed = await services.checkout.confirmAcknowledged(
      cart.guestToken,
      randomUUID(),
      {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      },
    );
    expect(changed).toMatchObject({
      code: 'PRICE_CHANGED',
      latestPricing: { total: '1000.20' },
    });
    expect(await counts()).toEqual(before);
    await expect(
      services.carts.getGuestCart(cart.guestToken),
    ).resolves.toMatchObject({
      items: [expect.objectContaining({ quantity: 1 })],
    });
    if (!('code' in changed)) throw new Error('Expected PRICE_CHANGED');

    const confirmed = await services.checkout.confirmAcknowledged(
      cart.guestToken,
      randomUUID(),
      {
        ...pickup,
        priceAcknowledgementToken:
          changed.latestPricing.priceAcknowledgement.token,
      },
    );
    expect(confirmed).toMatchObject({ total: '1000.20' });
  });

  it('detects metal-rate, making-charge, and fixed-component changes exactly', async () => {
    const product = await createProduct({ dynamic: true, stock: 4 });
    const componentId = randomUUID();
    await databaseClient.query(
      `INSERT INTO "VariantPriceComponent" (
        "id", "variantId", "componentType", "name", "amount",
        "currencyCode", "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'OTHER', 'Certificate', 0.10, 'INR',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [componentId, product.variantId],
    );
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);

    let preview = await services.checkout.preview(cart.guestToken, pickup);
    await databaseClient.query(
      `INSERT INTO "MetalRate" (
        "id", "metalCategory", "rateAmount", "currencyCode",
        "basisWeight", "basisUnit", "effectiveAt", "recordedAt"
      ) VALUES ($1, 'GOLD_18K', 1001, 'INR', 1, 'GRAM',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [randomUUID()],
    );
    let changed = await services.checkout.confirmAcknowledged(
      cart.guestToken,
      randomUUID(),
      {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      },
    );
    expect(changed).toMatchObject({ code: 'PRICE_CHANGED' });

    preview = 'code' in changed ? changed.latestPricing : preview;
    await databaseClient.query(
      `UPDATE "ProductMakingChargeRule" SET "chargeValue" = 0.20,
        "updatedAt" = CURRENT_TIMESTAMP WHERE "productId" = $1`,
      [product.productId],
    );
    changed = await services.checkout.confirmAcknowledged(
      cart.guestToken,
      randomUUID(),
      {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      },
    );
    expect(changed).toMatchObject({ code: 'PRICE_CHANGED' });

    preview = 'code' in changed ? changed.latestPricing : preview;
    await databaseClient.query(
      `UPDATE "VariantPriceComponent" SET "amount" = 0.20,
        "updatedAt" = CURRENT_TIMESTAMP WHERE "id" = $1`,
      [componentId],
    );
    changed = await services.checkout.confirmAcknowledged(
      cart.guestToken,
      randomUUID(),
      {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      },
    );
    expect(changed).toMatchObject({ code: 'PRICE_CHANGED' });
  });

  it('rejects invalid, expired, and cross-cart acknowledgements', async () => {
    const product = await createProduct({ stock: 4 });
    const first = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const second = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const preview = await services.checkout.preview(first.guestToken, pickup);

    await expect(
      services.checkout.confirmAcknowledged(second.guestToken, randomUUID(), {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      }),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_PRICE_ACKNOWLEDGEMENT' },
    });
    await expect(
      services.checkout.confirmAcknowledged(first.guestToken, randomUUID(), {
        ...pickup,
        priceAcknowledgementToken: 'invalid',
      }),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_PRICE_ACKNOWLEDGEMENT' },
    });

    const fast = serviceSet(prisma, 15, 0.001);
    const expiring = await fast.checkout.preview(first.guestToken, pickup);
    await databaseClient.query('SELECT pg_sleep(0.1)');
    await expect(
      fast.checkout.confirmAcknowledged(first.guestToken, randomUUID(), {
        ...pickup,
        priceAcknowledgementToken: expiring.priceAcknowledgement.token,
      }),
    ).rejects.toMatchObject({
      response: { code: 'INVALID_PRICE_ACKNOWLEDGEMENT' },
    });
  });

  it('detects quantity changes and cannot consume a stale acknowledgement concurrently', async () => {
    const product = await createProduct({ stock: 5 });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const preview = await services.checkout.preview(cart.guestToken, pickup);
    const before = await counts();
    await services.carts.updateItem(
      cart.guestToken,
      cart.cart.items[0]!.itemId,
      2,
    );
    const results = await Promise.all([
      services.checkout.confirmAcknowledged(cart.guestToken, randomUUID(), {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      }),
      services.checkout.confirmAcknowledged(cart.guestToken, randomUUID(), {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      }),
    ]);
    expect(results).toEqual([
      expect.objectContaining({ code: 'PRICE_CHANGED' }),
      expect.objectContaining({ code: 'PRICE_CHANGED' }),
    ]);
    const state = await counts();
    const cartOrders = await databaseClient.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "Order" WHERE "cartId" = (
        SELECT "id" FROM "Cart" WHERE "publicId" = $1
      )`,
      [cart.cart.cartId],
    );
    expect(cartOrders.rows[0]!.count).toBe(0);
    expect(state).toEqual(before);
  });

  it('expires the linked awaiting-payment order in the order expiry transaction', async () => {
    const fastServices = serviceSet(prisma, 0.01);
    const product = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems(
      [{ variantId: product.variantId, quantity: 1 }],
      fastServices,
    );
    const order = await fastServices.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
      order.reservationExpiresAt,
    ]);
    const reservationSummary =
      await fastServices.expiry.expireEligibleReservations(10, 2);
    expect(reservationSummary.expiredCount).toBe(0);
    const summary = await fastServices.orderExpiry.expireEligibleOrders(10, 2);
    expect(summary.expiredCount).toBeGreaterThanOrEqual(1);
    const state = await databaseClient.query<{
      orderStatus: string;
      reservationStatus: string;
      quantityReserved: number;
      quantityOnHand: number;
      releaseMovements: number;
    }>(
      `SELECT o."status" AS "orderStatus",
              r."status" AS "reservationStatus", i."quantityReserved",
              i."quantityOnHand",
              (SELECT count(*)::int FROM "InventoryMovement" m
                WHERE m."referenceType" = 'INVENTORY_RESERVATION'
                  AND m."referenceId" = r."id"::text
                  AND m."movementType" = 'RESERVATION_RELEASE')
                AS "releaseMovements"
         FROM "Order" o
         JOIN "OrderItem" oi ON oi."orderId" = o."id"
         JOIN "InventoryReservation" r ON r."orderItemId" = oi."id"
         JOIN "Inventory" i ON i."id" = r."inventoryId"
        WHERE o."publicId" = $1`,
      [order.orderId],
    );
    expect(state.rows[0]).toEqual({
      orderStatus: 'EXPIRED',
      reservationStatus: 'EXPIRED',
      quantityReserved: 0,
      quantityOnHand: 2,
      releaseMovements: 1,
    });
    await expect(
      fastServices.orderExpiry.expireEligibleOrders(10, 2),
    ).resolves.toMatchObject({ expiredCount: 0 });
  });

  it('serializes a future payment transition against order expiry', async () => {
    const fast = serviceSet(prisma, 0.01);
    const product = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems(
      [{ variantId: product.variantId, quantity: 1 }],
      fast,
    );
    const order = await fast.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
      order.expiresAt,
    ]);
    await Promise.allSettled([
      fast.orderExpiry.expireEligibleOrders(1, 1),
      prisma.$executeRaw`
        UPDATE "Order"
           SET "status" = 'CONFIRMED', "paymentStatus" = 'PAID',
               "updatedAt" = CURRENT_TIMESTAMP
         WHERE "publicId" = ${order.orderId}::uuid
      `,
    ]);
    const state = await databaseClient.query<{
      status: string;
      paymentStatus: string;
      active: number;
      expired: number;
      quantityReserved: number;
    }>(
      `SELECT o."status", o."paymentStatus",
              count(r."id") FILTER (WHERE r."status" = 'ACTIVE')::int AS active,
              count(r."id") FILTER (WHERE r."status" = 'EXPIRED')::int AS expired,
              max(i."quantityReserved")::int AS "quantityReserved"
         FROM "Order" o
         JOIN "OrderItem" oi ON oi."orderId" = o."id"
         JOIN "InventoryReservation" r ON r."orderItemId" = oi."id"
         JOIN "Inventory" i ON i."id" = r."inventoryId"
        WHERE o."publicId" = $1 GROUP BY o."id"`,
      [order.orderId],
    );
    expect([
      {
        status: 'EXPIRED',
        paymentStatus: 'UNPAID',
        active: 0,
        expired: 1,
        quantityReserved: 0,
      },
      {
        status: 'CONFIRMED',
        paymentStatus: 'PAID',
        active: 1,
        expired: 0,
        quantityReserved: 1,
      },
    ]).toContainEqual(state.rows[0]);
  });

  it('expires made-to-order-only and mixed orders independently of reservation discovery', async () => {
    const fast = serviceSet(prisma, 0.01);
    const made = await createProduct({ fulfilmentType: 'MADE_TO_ORDER' });
    const stock = await createProduct({ stock: 3 });
    const madeCart = await guestCartWithItems(
      [{ variantId: made.variantId, quantity: 1 }],
      fast,
    );
    const mixedCart = await guestCartWithItems(
      [
        { variantId: made.variantId, quantity: 1 },
        { variantId: stock.variantId, quantity: 2 },
      ],
      fast,
    );
    const madeOrder = await fast.checkout.confirm(
      madeCart.guestToken,
      randomUUID(),
      pickup,
    );
    const mixedOrder = await fast.checkout.confirm(
      mixedCart.guestToken,
      randomUUID(),
      pickup,
    );
    expect(madeOrder.expiresAt).toBeTruthy();
    expect(madeOrder.reservationExpiresAt).toBeNull();
    await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
      mixedOrder.expiresAt,
    ]);
    const summaries = await Promise.all([
      fast.orderExpiry.expireEligibleOrders(1, 4),
      serviceSet(prisma, 0.01).orderExpiry.expireEligibleOrders(1, 4),
    ]);
    expect(summaries.reduce((sum, item) => sum + item.expiredCount, 0)).toBe(2);

    const states = await databaseClient.query<{
      publicId: string;
      status: string;
      activeReservations: number;
    }>(
      `SELECT o."publicId"::text AS "publicId", o."status",
              count(r."id") FILTER (WHERE r."status" = 'ACTIVE')::int
                AS "activeReservations"
         FROM "Order" o
         LEFT JOIN "OrderItem" oi ON oi."orderId" = o."id"
         LEFT JOIN "InventoryReservation" r ON r."orderItemId" = oi."id"
        WHERE o."publicId" IN ($1, $2)
        GROUP BY o."id"`,
      [madeOrder.orderId, mixedOrder.orderId],
    );
    expect(states.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'EXPIRED', activeReservations: 0 }),
        expect.objectContaining({ status: 'EXPIRED', activeReservations: 0 }),
      ]),
    );
  });

  it('does not expire future, paid-confirmed, confirmed, or cancelled orders', async () => {
    const product = await createProduct({ fulfilmentType: 'MADE_TO_ORDER' });
    const orders = [];
    for (let index = 0; index < 4; index += 1) {
      const cart = await guestCartWithItems([
        { variantId: product.variantId, quantity: 1 },
      ]);
      orders.push(
        await services.checkout.confirm(cart.guestToken, randomUUID(), pickup),
      );
    }
    await databaseClient.query(
      `UPDATE "Order" SET "status" = 'CONFIRMED', "paymentStatus" = 'PAID',
        "updatedAt" = CURRENT_TIMESTAMP WHERE "publicId" = $1`,
      [orders[1]!.orderId],
    );
    await databaseClient.query(
      `UPDATE "Order" SET "status" = 'CONFIRMED',
        "updatedAt" = CURRENT_TIMESTAMP WHERE "publicId" = $1`,
      [orders[2]!.orderId],
    );
    await databaseClient.query(
      `UPDATE "Order" SET "status" = 'CANCELLED',
        "updatedAt" = CURRENT_TIMESTAMP WHERE "publicId" = $1`,
      [orders[3]!.orderId],
    );
    await services.orderExpiry.expireEligibleOrders(100, 2);
    const states = await databaseClient.query<{ status: string }>(
      `SELECT "status" FROM "Order" WHERE "publicId" = ANY($1::uuid[])
        ORDER BY "publicId"`,
      [orders.map((order) => order.orderId)],
    );
    expect(states.rows.map((row) => row.status).sort()).toEqual([
      'AWAITING_PAYMENT',
      'CANCELLED',
      'CONFIRMED',
      'CONFIRMED',
    ]);
  });

  it('rolls back every reservation release when order expiry fails midway', async () => {
    const fast = serviceSet(prisma, 0.01);
    const first = await createProduct({ stock: 2 });
    const second = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems(
      [
        { variantId: first.variantId, quantity: 1 },
        { variantId: second.variantId, quantity: 1 },
      ],
      fast,
    );
    const order = await fast.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
      order.expiresAt,
    ]);
    const failingReservation = await databaseClient.query<{ id: string }>(
      `SELECT r."id"::text FROM "InventoryReservation" r
        JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
        JOIN "Order" o ON o."id" = oi."orderId"
       WHERE o."publicId" = $1 ORDER BY r."id" LIMIT 1`,
      [order.orderId],
    );
    const made = await createProduct({ fulfilmentType: 'MADE_TO_ORDER' });
    const laterCart = await guestCartWithItems(
      [{ variantId: made.variantId, quantity: 1 }],
      fast,
    );
    const laterOrder = await fast.checkout.confirm(
      laterCart.guestToken,
      randomUUID(),
      pickup,
    );
    await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
      laterOrder.expiresAt,
    ]);
    await databaseClient.query(`
      CREATE FUNCTION "test_fail_order_expiry_movement"()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."movementType" = 'RESERVATION_RELEASE'
           AND NEW."referenceId" = '${failingReservation.rows[0]!.id}' THEN
          RAISE EXCEPTION 'injected order expiry movement failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER "test_fail_order_expiry_movement_trg"
      BEFORE INSERT ON "InventoryMovement" FOR EACH ROW
      EXECUTE FUNCTION "test_fail_order_expiry_movement"();
    `);
    const summary = await fast.orderExpiry.expireEligibleOrders(2, 2);
    expect(summary).toMatchObject({ skippedCount: 1 });
    expect(summary.expiredCount).toBeGreaterThanOrEqual(1);
    const state = await databaseClient.query<{
      status: string;
      active: number;
      reserved: number;
    }>(
      `SELECT o."status",
              count(r."id") FILTER (WHERE r."status" = 'ACTIVE')::int AS active,
              sum(i."quantityReserved")::int AS reserved
         FROM "Order" o
         JOIN "OrderItem" oi ON oi."orderId" = o."id"
         JOIN "InventoryReservation" r ON r."orderItemId" = oi."id"
         JOIN "Inventory" i ON i."id" = r."inventoryId"
        WHERE o."publicId" = $1 GROUP BY o."id"`,
      [order.orderId],
    );
    expect(state.rows[0]).toEqual({
      status: 'AWAITING_PAYMENT',
      active: 2,
      reserved: 2,
    });
    const laterState = await databaseClient.query<{ status: string }>(
      `SELECT "status" FROM "Order" WHERE "publicId" = $1`,
      [laterOrder.orderId],
    );
    expect(laterState.rows[0]!.status).toBe('EXPIRED');
  });

  it('releases only remaining active reservations when one was already expired', async () => {
    const fast = serviceSet(prisma, 0.01);
    const first = await createProduct({ stock: 2 });
    const second = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems(
      [
        { variantId: first.variantId, quantity: 1 },
        { variantId: second.variantId, quantity: 1 },
      ],
      fast,
    );
    const order = await fast.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
      order.expiresAt,
    ]);
    const reservations = await databaseClient.query<{ id: string }>(
      `SELECT r."id"::text FROM "InventoryReservation" r
        JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
        JOIN "Order" o ON o."id" = oi."orderId"
       WHERE o."publicId" = $1 ORDER BY r."id"`,
      [order.orderId],
    );
    await fast.inventory.releaseReservation(
      reservations.rows[0]!.id,
      'EXPIRED',
    );
    await fast.orderExpiry.expireEligibleOrders(10, 2);
    const final = await databaseClient.query<{
      status: string;
      movements: number;
    }>(
      `SELECT r."status",
              count(m."id") FILTER (
                WHERE m."movementType" = 'RESERVATION_RELEASE'
              )::int AS movements
         FROM "InventoryReservation" r
         LEFT JOIN "InventoryMovement" m
           ON m."referenceId" = r."id"::text
          AND m."referenceType" = 'INVENTORY_RESERVATION'
        WHERE r."id" = ANY($1::uuid[])
        GROUP BY r."id"`,
      [reservations.rows.map((reservation) => reservation.id)],
    );
    expect(final.rows).toHaveLength(2);
    expect(final.rows).toEqual([
      expect.objectContaining({ status: 'EXPIRED', movements: 1 }),
      expect.objectContaining({ status: 'EXPIRED', movements: 1 }),
    ]);
  });

  it('prevents cart mutation after checkout while failed checkout leaves it usable', async () => {
    const successfulProduct = await createProduct({ stock: 2 });
    const successfulCart = await guestCartWithItems([
      { variantId: successfulProduct.variantId, quantity: 1 },
    ]);
    await services.checkout.confirm(
      successfulCart.guestToken,
      randomUUID(),
      pickup,
    );
    await expect(
      services.carts.addItem(
        successfulCart.guestToken,
        successfulProduct.variantId,
        1,
      ),
    ).rejects.toThrow(/cart was not found or has expired/iu);

    const failedProduct = await createProduct({ stock: 1 });
    const failedCart = await guestCartWithItems([
      { variantId: failedProduct.variantId, quantity: 1 },
    ]);
    await services.inventory.reserve({
      variantId: failedProduct.variantId,
      quantity: 1,
      referenceType: 'TEST',
      referenceId: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(
      services.checkout.confirm(failedCart.guestToken, randomUUID(), pickup),
    ).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_STOCK' } });
    await expect(
      services.carts.removeItem(
        failedCart.guestToken,
        failedCart.cart.items[0]!.itemId,
      ),
    ).resolves.toMatchObject({ items: [] });
  });

  it('keeps historical snapshots stable after catalogue and pricing changes', async () => {
    const product = await createProduct({ stock: 2, fixedPrice: '999.00' });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const order = await services.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    await databaseClient.query(
      `UPDATE "Product" SET "name" = 'Renamed product', "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = $1`,
      [product.productId],
    );
    await databaseClient.query(
      `UPDATE "VariantPricing" SET "fixedSellingPrice" = 1999,
        "updatedAt" = CURRENT_TIMESTAMP WHERE "variantId" = $1`,
      [product.variantId],
    );
    const snapshot = await databaseClient.query<{
      productName: string;
      unitPrice: string;
      lineTotal: string;
    }>(
      `SELECT oi."productName", oi."unitPrice"::text, oi."lineTotal"::text
         FROM "OrderItem" oi JOIN "Order" o ON o."id" = oi."orderId"
        WHERE o."publicId" = $1`,
      [order.orderId],
    );
    expect(snapshot.rows[0]).toEqual({
      productName: 'Checkout Ring',
      unitPrice: '999.00',
      lineTotal: '999.00',
    });
  });

  it('retains order history when catalogue deletion is attempted', async () => {
    const product = await createProduct({ stock: 2 });
    const cart = await guestCartWithItems([
      { variantId: product.variantId, quantity: 1 },
    ]);
    const order = await services.checkout.confirm(
      cart.guestToken,
      randomUUID(),
      pickup,
    );
    await expect(
      databaseClient.query(`DELETE FROM "Product" WHERE "id" = $1`, [
        product.productId,
      ]),
    ).rejects.toThrow(/must be archived/iu);
    await expect(
      databaseClient.query(`DELETE FROM "ProductVariant" WHERE "id" = $1`, [
        product.variantId,
      ]),
    ).rejects.toThrow();
    const retained = await databaseClient.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM "OrderItem" oi
        JOIN "Order" o ON o."id" = oi."orderId" WHERE o."publicId" = $1`,
      [order.orderId],
    );
    expect(retained.rows[0]!.count).toBe(1);
  });
});
