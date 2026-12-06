import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { EnvironmentVariables } from '../src/config/environment.validation.js';
import { Prisma } from '../src/generated/prisma/client.js';
import { AccessGuardService } from '../src/features/auth/auth.guards.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { CheckoutController } from '../src/features/checkout/checkout.controller.js';
import { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import { CheckoutService } from '../src/features/checkout/checkout.service.js';
import { OrderExpiryService } from '../src/features/checkout/order-expiry.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { OrdersModule } from '../src/features/orders/orders.module.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  authorizationConfig,
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';

const pickup = {
  fulfilmentMethod: 'SHOWROOM_PICKUP' as const,
  contact: {
    recipientName: 'Historical recipient',
    phone: '+919876543210',
    email: 'receipt@example.test',
  },
};

describe('Order reads with PostgreSQL, real checkout and live staff authorization', () => {
  let f: CatalogueAuthorizationFixture;
  let app: INestApplication;
  let carts: CartService;
  let checkout: CheckoutService;
  let inventory: InventoryService;
  let expiry: OrderExpiryService;
  let tracked: Awaited<ReturnType<CatalogueAuthorizationFixture['product']>>;
  let made: typeof tracked;
  let first: Awaited<ReturnType<typeof place>>;
  let second: Awaited<ReturnType<typeof place>>;
  let mixed: Awaited<ReturnType<typeof place>>;
  const base = '/api/v1/admin/orders';
  const auth = (role = 'ADMIN') => `Bearer ${f.users[role]!.token}`;

  function service(ttl = 15) {
    const prisma = f.prisma as unknown as PrismaService;
    const config = new ConfigService({
      CART_TTL_DAYS: 30,
      CART_MAX_ITEM_QUANTITY: 10,
      CHECKOUT_RESERVATION_TTL_MINUTES: ttl,
      CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: 15,
    }) as ConfigService<EnvironmentVariables, true>;
    const pricing = new PricingService(prisma);
    const cart = new CartService(
      prisma,
      pricing,
      new CartTokenService(),
      config,
    );
    return {
      cart,
      checkout: new CheckoutService(
        prisma,
        cart,
        pricing,
        inventory,
        new CheckoutPriceAcknowledgementService(config),
        config,
      ),
    };
  }

  async function place(variantIds: string[], ttl = 15) {
    const services = service(ttl);
    const guest = await services.cart.createGuestCart();
    for (const variantId of variantIds)
      await services.cart.addItem(guest.guestToken, variantId, 1);
    const preview = await services.checkout.preview(guest.guestToken, pickup);
    const body = {
      ...pickup,
      priceAcknowledgementToken: preview.priceAcknowledgement.token,
    };
    const key = randomUUID();
    const order = await services.checkout.confirm(guest.guestToken, key, body);
    if ('code' in order) throw new Error('Unexpected fixture price change');
    return { guest, order, body, key };
  }

  async function state() {
    return {
      orders: await f.prisma.order.findMany({ orderBy: { id: 'asc' } }),
      items: await f.prisma.orderItem.findMany({ orderBy: { id: 'asc' } }),
      carts: await f.prisma.cart.findMany({ orderBy: { id: 'asc' } }),
      acknowledgements: await f.prisma.checkoutPriceAcknowledgement.findMany({
        orderBy: { id: 'asc' },
      }),
      inventory: await f.prisma.inventory.findMany({ orderBy: { id: 'asc' } }),
      reservations: await f.prisma.inventoryReservation.findMany({
        orderBy: { id: 'asc' },
      }),
      movements: await f.prisma.inventoryMovement.findMany({
        orderBy: { id: 'asc' },
      }),
    };
  }

  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
    inventory = new InventoryService(f.prisma as unknown as PrismaService);
    ({ cart: carts, checkout } = service());
    expiry = new OrderExpiryService(
      f.prisma as unknown as PrismaService,
      inventory,
    );
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [() => authorizationConfig],
        }),
        OrdersModule,
      ],
      controllers: [CheckoutController],
      providers: [{ provide: CheckoutService, useValue: checkout }],
    })
      .overrideProvider(PrismaService)
      .useValue(f.prisma)
      .overrideProvider(AccessGuardService)
      .useValue(f.access)
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    tracked = await f.catalogue.createProduct(
      { ...f.input(), name: 'Original ring', status: 'ACTIVE' },
      f.users['ADMIN']!.principal,
    );
    made = await f.catalogue.createProduct(
      {
        ...f.input(),
        name: 'Original made ring',
        status: 'ACTIVE',
        fulfilmentType: 'MADE_TO_ORDER',
      },
      f.users['ADMIN']!.principal,
    );
    await inventory.stockIn(tracked.variants[0]!.id, 30);
    await f.prisma.$transaction(async (tx) => {
      const option = await tx.productOption.create({
        data: {
          productId: tracked.id,
          name: 'Size',
          values: { create: { value: '12' } },
        },
        include: { values: true },
      });
      await tx.variantOptionSelection.create({
        data: {
          variantId: tracked.variants[0]!.id,
          productId: tracked.id,
          optionId: option.id,
          optionValueId: option.values[0]!.id,
        },
      });
    });
    first = await place([tracked.variants[0]!.id]);
    second = await place([made.variants[0]!.id]);
    mixed = await place([tracked.variants[0]!.id, made.variants[0]!.id]);
  }, 120000);
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });

  it('lists and paginates with a deterministic database tie-breaker and minimal public fields', async () => {
    const expected = await f.prisma.order.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { publicId: true },
    });
    const found: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const response = await request(app.getHttpServer())
        .get(base)
        .query({ page, limit: 1 })
        .set('Authorization', auth())
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(response.body).toMatchObject({ page, limit: 1, total: 3 });
      expect(response.body.items).toHaveLength(1);
      expect(Object.keys(response.body.items[0]).sort()).toEqual(
        [
          'orderId',
          'createdAt',
          'recipientName',
          'currency',
          'total',
          'fulfilmentMethod',
          'orderStatus',
          'paymentStatus',
          'expiresAt',
          'reservationExpiresAt',
          'reservationSummary',
        ].sort(),
      );
      found.push(response.body.items[0].orderId);
    }
    expect(found).toEqual(expected.map((row) => row.publicId));
    const beyond = await request(app.getHttpServer())
      .get(base)
      .query({ page: 10, limit: 1 })
      .set('Authorization', auth())
      .expect(200);
    expect(beyond.body).toMatchObject({
      items: [],
      total: 3,
      page: 10,
      limit: 1,
    });
  });

  it('combines exact public reference, status and inclusive/exclusive timezone-aware date filters before pagination', async () => {
    const time = new Date(first.order.createdAt).getTime();
    const query = {
      orderId: first.order.orderId.toUpperCase(),
      orderStatus: 'AWAITING_PAYMENT',
      createdFrom: new Date(time).toISOString(),
      createdTo: new Date(time + 1).toISOString(),
      limit: 1,
    };
    const response = await request(app.getHttpServer())
      .get(base)
      .query(query)
      .set('Authorization', auth())
      .expect(200);
    expect(response.body.total).toBe(1);
    expect(response.body.items[0].orderId).toBe(first.order.orderId);
    const offset = await request(app.getHttpServer())
      .get(base)
      .query({
        ...query,
        createdFrom: new Date(time).toISOString().replace('Z', '+00:00'),
      })
      .set('Authorization', auth())
      .expect(200);
    expect(offset.body).toEqual(response.body);
    for (const filters of [
      { orderStatus: 'CONFIRMED' },
      { orderId: randomUUID() },
      { createdTo: first.order.createdAt },
      { createdFrom: new Date(Date.now() + 3600000).toISOString() },
    ]) {
      const empty = await request(app.getHttpServer())
        .get(base)
        .query(filters)
        .set('Authorization', auth())
        .expect(200);
      expect(empty.body.items).not.toContainEqual(
        expect.objectContaining({ orderId: first.order.orderId }),
      );
    }
  });

  it.each([
    { page: '0' },
    { page: '1.5' },
    { page: '2147483648' },
    { limit: '101' },
    { limit: '-1' },
    { orderStatus: 'READY_FOR_PICKUP' },
    { orderId: 'invalid' },
    { paymentStatus: 'PAID' },
    { createdFrom: '2026-02-30T00:00:00Z' },
    { createdFrom: '2026-11-28' },
    { createdTo: '2026-11-28T12:00:00' },
    { createdFrom: '2026-11-29T00:00:00Z', createdTo: '2026-11-28T00:00:00Z' },
    { createdFrom: '2026-11-28T00:00:00Z', createdTo: '2026-11-28T00:00:00Z' },
  ])(
    'rejects invalid or unsupported list query %j without cacheability',
    async (filters) => {
      await request(app.getHttpServer())
        .get(base)
        .query(filters)
        .set('Authorization', auth())
        .expect(400)
        .expect('Cache-Control', 'no-store');
    },
  );

  it.each(['ADMIN', 'SUPER_ADMIN'])(
    'permits %s reads using live staff authentication',
    async (role) => {
      await request(app.getHttpServer())
        .get(base)
        .set('Authorization', auth(role))
        .expect(200);
      await request(app.getHttpServer())
        .get(`${base}/${first.order.orderId}`)
        .set('Authorization', auth(role))
        .expect(200)
        .expect('Cache-Control', 'no-store');
    },
  );

  it('rejects absent authentication, unsupported roles, missing permissions, revoked sessions and customer tokens', async () => {
    for (const path of [base, `${base}/${first.order.orderId}`]) {
      await request(app.getHttpServer())
        .get(path)
        .expect(401)
        .expect('Cache-Control', 'no-store');
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', auth('ORDER_MANAGER'))
        .expect(403)
        .expect('Cache-Control', 'no-store');
    }
    const role = await f.prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const permission = await f.prisma.permission.findUniqueOrThrow({
      where: { code: 'orders.read' },
    });
    const grant = { roleId: role.id, permissionId: permission.id };
    await f.prisma.rolePermission.delete({
      where: { roleId_permissionId: grant },
    });
    try {
      for (const path of [base, `${base}/${first.order.orderId}`])
        await request(app.getHttpServer())
          .get(path)
          .set('Authorization', auth())
          .expect(403)
          .expect('Cache-Control', 'no-store');
    } finally {
      await f.prisma.rolePermission.create({ data: grant });
    }
    const revoked = await f.staff(['ADMIN']);
    await f.prisma.authSession.update({
      where: { id: revoked.session.id },
      data: { revokedAt: new Date() },
    });
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', `Bearer ${revoked.token}`)
      .expect(401);
    // A genuine customer-domain token must never authorize staff reads.
    const { TokenService } =
      await import('../src/features/auth/token.service.js');
    const tokens = new TokenService(
      new ConfigService(authorizationConfig) as ConfigService<
        EnvironmentVariables,
        true
      >,
    );
    const customerToken = tokens.createAccessToken({
      subjectType: 'CUSTOMER',
      subjectId: randomUUID(),
      sessionId: randomUUID(),
    });
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(403);
  });

  it('returns uniform guest not-found responses for absent, wrong, malformed and unrelated credentials or references', async () => {
    const cases: Array<[string, string | undefined]> = [
      [first.order.orderId, undefined],
      [first.order.orderId, 'invalid'],
      [first.order.orderId, new CartTokenService().generate()],
      [first.order.orderId, second.guest.guestToken],
      [randomUUID(), first.guest.guestToken],
      ['invalid', first.guest.guestToken],
      ['invalid', undefined],
      ['00000000-0000-0000-0000-000000000000', first.guest.guestToken],
    ];
    let expected: unknown;
    for (const [id, token] of cases) {
      const call = request(app.getHttpServer()).get(`/api/v1/orders/${id}`);
      if (token) call.set('X-Cart-Token', token);
      const response = await call
        .expect(404)
        .expect('Cache-Control', 'no-store');
      expected ??= response.body;
      expect(response.body).toEqual(expected);
    }
    await request(app.getHttpServer())
      .get(`/api/v1/orders/${first.order.orderId}`)
      .set('Authorization', auth())
      .expect(404);
  });

  it('returns only historical public receipt fields and does not accept internal database identifiers', async () => {
    const response = await request(app.getHttpServer())
      .get(`/api/v1/orders/${first.order.orderId}`)
      .set('X-Cart-Token', first.guest.guestToken)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toEqual(first.order);
    const stored = await f.prisma.order.findUniqueOrThrow({
      where: { publicId: first.order.orderId },
    });
    await request(app.getHttpServer())
      .get(`/api/v1/orders/${stored.id}`)
      .set('X-Cart-Token', first.guest.guestToken)
      .expect(404);
    await request(app.getHttpServer())
      .get(`${base}/${stored.id}`)
      .set('Authorization', auth())
      .expect(404);
    await request(app.getHttpServer())
      .get(`${base}/invalid`)
      .set('Authorization', auth())
      .expect(400);
    expect(JSON.stringify(response.body)).not.toMatch(
      /internalId|cartId|customerId|productId|variantId|orderItemId|reservationId|tokenHash|idempotency|pricingHash|priceAcknowledgement|pricingBreakdown/,
    );
  });

  it('rejects guest access to customer-owned orders even with an unrelated valid cart capability', async () => {
    const customer = await f.prisma.customer.create({
      data: { firstName: 'Account', lastName: 'Customer' },
    });
    await carts.createCustomerCart(customer.id);
    await carts.addCustomerItem(customer.id, made.variants[0]!.id, 1);
    const preview = await checkout.preview(undefined, pickup, customer.id);
    const result = await checkout.confirm(
      undefined,
      randomUUID(),
      {
        ...pickup,
        priceAcknowledgementToken: preview.priceAcknowledgement.token,
      },
      customer.id,
    );
    if ('code' in result) throw new Error('Unexpected price change');
    await request(app.getHttpServer())
      .get(`/api/v1/orders/${result.orderId}`)
      .set('X-Cart-Token', first.guest.guestToken)
      .expect(404);
    await request(app.getHttpServer())
      .get(`${base}/${result.orderId}`)
      .set('Authorization', auth())
      .expect(200);
  });

  it('projects actual reservations, separates made-to-order lines and performs no writes', async () => {
    const before = await state();
    for (const [placed, count] of [
      [first, 1],
      [second, 0],
      [mixed, 1],
    ] as const) {
      const response = await request(app.getHttpServer())
        .get(`${base}/${placed.order.orderId}`)
        .set('Authorization', auth())
        .expect(200);
      expect(response.body.reservationSummary).toEqual({
        status: count ? 'ACTIVE' : 'NOT_REQUIRED',
        trackedItemCount: count,
        activeCount: count,
        releasedCount: 0,
        consumedCount: 0,
        expiredCount: 0,
        missingCount: 0,
      });
      for (const item of response.body.items) {
        if (item.fulfilmentType === 'MADE_TO_ORDER')
          expect(item.reservation).toBeNull();
        else
          expect(item.reservation).toMatchObject({
            status: 'ACTIVE',
            quantity: 1,
            expiresAt: placed.order.reservationExpiresAt,
            releasedAt: null,
          });
      }
      expect(JSON.stringify(response.body)).not.toMatch(
        /internalId|cartId|customerId|productId|variantId|orderItemId|inventoryId|tokenHash|idempotency|pricingHash|priceAcknowledgement|pricingBreakdown/,
      );
      await request(app.getHttpServer())
        .get(`/api/v1/orders/${placed.order.orderId}`)
        .set('X-Cart-Token', placed.guest.guestToken)
        .expect(200);
    }
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', auth())
      .expect(200);
    expect(await state()).toEqual(before);
  });

  it('preserves stored names, SKU, options and prices after catalogue edits and withdrawal', async () => {
    const original = first.order.items[0]!;
    expect(original.variant).toEqual({
      options: [{ name: 'Size', value: '12' }],
    });
    await f.prisma.productOption.updateMany({
      where: { productId: tracked.id },
      data: { name: 'Changed option' },
    });
    await f.prisma.productOptionValue.updateMany({
      where: { productId: tracked.id },
      data: { value: 'Changed value' },
    });
    await f.prisma.product.update({
      where: { id: tracked.id },
      data: { name: 'Changed current product' },
    });
    await f.prisma.productVariant.update({
      where: { id: tracked.variants[0]!.id },
      data: { sku: `CHANGED-${randomUUID()}`, isActive: false },
    });
    await f.prisma.variantPricing.update({
      where: { variantId: tracked.variants[0]!.id },
      data: { fixedSellingPrice: '9876.54' },
    });
    const detail = await request(app.getHttpServer())
      .get(`${base}/${first.order.orderId}`)
      .set('Authorization', auth())
      .expect(200);
    expect(detail.body.items[0]).toMatchObject(original);
    expect(detail.body.total).toBe(first.order.total);
    const receipt = await request(app.getHttpServer())
      .get(`/api/v1/orders/${first.order.orderId}`)
      .set('X-Cart-Token', first.guest.guestToken)
      .expect(200);
    expect(receipt.body).toEqual(first.order);
  });

  it('keeps overdue ACTIVE state unchanged until atomic expiry and remains readable after expiry', async () => {
    const placed = await place([made.variants[0]!.id], 0.02);
    // Use another tracked product because the historical-snapshot test withdrew the first one.
    const product = await f.catalogue.createProduct(
      { ...f.input(), status: 'ACTIVE' },
      f.users['ADMIN']!.principal,
    );
    await inventory.stockIn(product.variants[0]!.id, 2);
    const held = await place([product.variants[0]!.id], 0.02);
    await f.prisma.$queryRaw(
      Prisma.sql`SELECT pg_sleep_until(${held.order.expiresAt}::timestamptz)::text`,
    );
    const before = await state();
    const overdue = await request(app.getHttpServer())
      .get(`${base}/${held.order.orderId}`)
      .set('Authorization', auth())
      .expect(200);
    expect(overdue.body).toMatchObject({
      orderStatus: 'AWAITING_PAYMENT',
      paymentStatus: 'UNPAID',
      reservationSummary: { status: 'ACTIVE' },
    });
    expect(await state()).toEqual(before);
    await expiry.expireEligibleOrders(100, 2);
    for (const value of [placed, held]) {
      const receipt = await request(app.getHttpServer())
        .get(`/api/v1/orders/${value.order.orderId}`)
        .set('X-Cart-Token', value.guest.guestToken)
        .expect(200);
      expect(receipt.body).toMatchObject({
        orderStatus: 'EXPIRED',
        paymentStatus: 'UNPAID',
        expiresAt: value.order.expiresAt,
      });
    }
    const expired = await request(app.getHttpServer())
      .get(`${base}/${held.order.orderId}`)
      .set('Authorization', auth())
      .expect(200);
    expect(expired.body).toMatchObject({
      reservationSummary: { status: 'EXPIRED', expiredCount: 1 },
    });
    expect(expired.body.items[0].reservation.releasedAt).toEqual(
      expect.any(String),
    );
    expect(await inventory.getBalance(product.variants[0]!.id)).toMatchObject({
      quantityOnHand: 2,
      quantityReserved: 0,
    });
    expect((await expiry.expireEligibleOrders(100, 2)).expiredCount).toBe(0);
    const filtered = await request(app.getHttpServer())
      .get(base)
      .query({ orderStatus: 'EXPIRED' })
      .set('Authorization', auth())
      .expect(200);
    expect(
      filtered.body.items.map((row: { orderId: string }) => row.orderId),
    ).toEqual(
      expect.arrayContaining([held.order.orderId, placed.order.orderId]),
    );
  });

  it('confirms concurrently through HTTP once, replays after acknowledgement deletion and preserves receipt after a new bag', async () => {
    const product = await f.catalogue.createProduct(
      { ...f.input(), status: 'ACTIVE' },
      f.users['ADMIN']!.principal,
    );
    await inventory.stockIn(product.variants[0]!.id, 3);
    const guest = await carts.createGuestCart();
    await carts.addItem(guest.guestToken, product.variants[0]!.id, 1);
    const preview = await request(app.getHttpServer())
      .post('/api/v1/checkout/preview')
      .set('X-Cart-Token', guest.guestToken)
      .send(pickup)
      .expect(200);
    const body = {
      ...pickup,
      priceAcknowledgementToken: preview.body.priceAcknowledgement.token,
    };
    const key = randomUUID();
    const confirm = () =>
      request(app.getHttpServer())
        .post('/api/v1/checkout/confirm')
        .set('X-Cart-Token', guest.guestToken)
        .set('Idempotency-Key', key)
        .send(body)
        .expect(200);
    const [a, b] = await Promise.all([confirm(), confirm()]);
    expect(a.body).toEqual(b.body);
    const stored = await f.prisma.order.findUniqueOrThrow({
      where: { publicId: a.body.orderId },
    });
    expect(
      await f.prisma.order.count({ where: { cartId: stored.cartId } }),
    ).toBe(1);
    expect(
      await f.prisma.checkoutPriceAcknowledgement.count({
        where: { cartId: stored.cartId },
      }),
    ).toBe(0);
    expect((await confirm()).body).toEqual(a.body);
    expect(await inventory.getBalance(product.variants[0]!.id)).toMatchObject({
      quantityOnHand: 3,
      quantityReserved: 1,
    });
    expect(
      await f.prisma.inventoryReservation.count({
        where: { orderItem: { orderId: stored.id } },
      }),
    ).toBe(1);
    await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', guest.guestToken)
      .set('Idempotency-Key', randomUUID())
      .send(body)
      .expect(409);
    await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', guest.guestToken)
      .set('Idempotency-Key', key)
      .send({
        ...body,
        contact: { ...pickup.contact, recipientName: 'Different details' },
      })
      .expect(409);
    const newBag = await carts.createGuestCart();
    await carts.addItem(newBag.guestToken, made.variants[0]!.id, 1);
    expect(
      (
        await request(app.getHttpServer())
          .get(`/api/v1/orders/${a.body.orderId}`)
          .set('X-Cart-Token', guest.guestToken)
          .expect(200)
      ).body,
    ).toEqual(a.body);
    await request(app.getHttpServer())
      .get(`/api/v1/orders/${a.body.orderId}`)
      .set('X-Cart-Token', newBag.guestToken)
      .expect(404);
  });

  it('documents three GET-only order paths and complete nested reservation response schemas', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    for (const path of [
      '/api/v1/admin/orders',
      '/api/v1/admin/orders/{orderId}',
      '/api/v1/orders/{orderId}',
    ])
      expect(Object.keys(doc.paths[path]!)).toEqual(['get']);
    const schemas = doc.components!.schemas!;
    expect(doc.paths[base]!.get!.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'page',
          schema: expect.objectContaining({ type: 'integer', default: 1 }),
        }),
        expect.objectContaining({
          name: 'limit',
          schema: expect.objectContaining({
            type: 'integer',
            default: 20,
            maximum: 100,
          }),
        }),
      ]),
    );
    expect(
      doc.paths['/api/v1/orders/{orderId}']!.get!.responses['404'],
    ).toMatchObject({
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/OrderNotFoundResponse' },
        },
      },
    });
    expect(schemas.AdminOrderDetailResponse).toMatchObject({
      properties: {
        items: {
          items: { $ref: '#/components/schemas/AdminOrderItemResponse' },
        },
        reservationSummary: {
          $ref: '#/components/schemas/OrderReservationSummaryResponse',
        },
      },
    });
    expect(schemas.AdminOrderItemResponse).toMatchObject({
      properties: { reservation: { nullable: true } },
    });
    expect(doc.paths[`${base}/{orderId}`]!.get!.security).toEqual([
      { bearer: [] },
    ]);
  });

  it('exposes no order mutation routes', async () => {
    for (const path of [
      `${base}/${first.order.orderId}/cancel`,
      `${base}/${first.order.orderId}/status`,
      `/api/v1/orders/${first.order.orderId}`,
    ]) {
      await request(app.getHttpServer())
        .post(path)
        .set('Authorization', auth())
        .send({ status: 'CONFIRMED' })
        .expect(404);
    }
  });
});
