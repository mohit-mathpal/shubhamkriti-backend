import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { applyCompleteCommerceSchema } from './helpers/commerce-schema.js';
import { Client } from 'pg';
import { EnvironmentVariables } from '../src/config/environment.validation.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { CartCleanupService } from '../src/features/cart/cart-cleanup.service.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

let adminClient: Client;
let databaseClient: Client;
let prisma: PrismaClient;
let secondPrisma: PrismaClient;
let carts: CartService;
let secondCarts: CartService;
let cleanup: CartCleanupService;
let secondCleanup: CartCleanupService;
let inventory: InventoryService;
let disposableDatabaseName: string;
let categoryId: string;

const config = {
  getOrThrow: vi.fn((key: keyof EnvironmentVariables) => {
    if (key === 'CART_TTL_DAYS') return 30;
    if (key === 'CART_MAX_ITEM_QUANTITY') return 10;
    throw new Error(`Unexpected configuration key ${key}`);
  }),
} as unknown as ConfigService<EnvironmentVariables, true>;
const tokens = new CartTokenService();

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
      'Integration tests refuse non-loopback PostgreSQL hosts; Neon and other persistent databases are forbidden',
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

interface ProductFixture {
  productId: string;
  variantId: string;
}

async function createProduct(
  options: {
    fulfilmentType?: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH';
    pricingMode?: 'FIXED' | 'DYNAMIC';
    fixedPrice?: number;
    metalCategory?: 'GOLD_18K' | 'SILVER';
    stock?: number;
  } = {},
): Promise<ProductFixture> {
  const productId = randomUUID();
  const variantId = randomUUID();
  const pricingMode = options.pricingMode ?? 'FIXED';
  await inTransaction(async () => {
    await databaseClient.query(
      `INSERT INTO "Product" (
        "id", "categoryId", "name", "slug", "description", "metalCategory",
        "fulfilmentType", "status", "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'Cart product', $3, 'Cart integration product', $4,
        $5, 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        productId,
        categoryId,
        `cart-product-${productId}`,
        options.metalCategory ?? 'GOLD_18K',
        options.fulfilmentType ?? 'READY_TO_SHIP',
      ],
    );
    await databaseClient.query(
      `INSERT INTO "ProductVariant" (
        "id", "productId", "sku", "netMetalWeight", "weightUnit",
        "isDefault", "isActive", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, 2, 'GRAM', true, true,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [variantId, productId, `CART-${variantId}`],
    );
    await databaseClient.query(
      `INSERT INTO "VariantPricing" (
        "id", "variantId", "pricingMode", "currencyCode", "fixedSellingPrice",
        "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, 'INR', $4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        randomUUID(),
        variantId,
        pricingMode,
        pricingMode === 'FIXED' ? (options.fixedPrice ?? 100) : null,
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
  if (
    (options.fulfilmentType ?? 'READY_TO_SHIP') !== 'MADE_TO_ORDER' &&
    (options.stock ?? 10) > 0
  ) {
    await inventory.stockIn(variantId, options.stock ?? 10);
  }
  return { productId, variantId };
}

async function internalCartId(publicId: string): Promise<string> {
  const cart = await prisma.cart.findUniqueOrThrow({
    where: { publicId },
    select: { id: true },
  });
  return cart.id;
}

async function createExpiredGuestCart(
  ageDays = 2,
): Promise<{ id: string; token: string }> {
  const token = tokens.generate();
  await databaseClient.query(
    `INSERT INTO "Cart" (
      "id", "publicId", "guestTokenHash", "customerId", "expiresAt",
      "createdAt", "updatedAt"
    ) VALUES ($1, $2, $3, NULL,
      CURRENT_TIMESTAMP - (($4 - 1) * INTERVAL '1 day'),
      CURRENT_TIMESTAMP - ($4 * INTERVAL '1 day'),
      CURRENT_TIMESTAMP - ($4 * INTERVAL '1 day'))`,
    [randomUUID(), randomUUID(), Buffer.from(tokens.hash(token)!), ageDays],
  );
  const result = await databaseClient.query<{ id: string }>(
    `SELECT "id" FROM "Cart" WHERE "guestTokenHash" = $1`,
    [Buffer.from(tokens.hash(token)!)],
  );
  return { id: result.rows[0]!.id, token };
}

async function createExpiredGuestCarts(count: number) {
  const carts: Array<{ id: string; token: string }> = [];
  for (let index = 0; index < count; index += 1) {
    carts.push(await createExpiredGuestCart());
  }
  return carts;
}

async function inventorySnapshot(variantId: string) {
  const result = await databaseClient.query<{
    quantityOnHand: number;
    quantityReserved: number;
    reservations: string;
    movements: string;
  }>(
    `SELECT i."quantityOnHand", i."quantityReserved",
      (SELECT count(*)::text FROM "InventoryReservation" r
        WHERE r."inventoryId" = i."id") AS reservations,
      (SELECT count(*)::text FROM "InventoryMovement" m
        WHERE m."inventoryId" = i."id") AS movements
     FROM "Inventory" i WHERE i."variantId" = $1`,
    [variantId],
  );
  return result.rows[0]!;
}

beforeAll(async () => {
  const adminUrl = getLocalAdminUrl();
  disposableDatabaseName = `shubhamkriti_cart_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  const version = await adminClient.query<{ version: string }>(
    `SHOW server_version_num`,
  );
  if (Number(version.rows[0]!.version) < 180_000) {
    throw new Error('Cart integration tests require PostgreSQL 18 or newer');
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
  const secondAdapter = new PrismaPg({
    connectionString: databaseUrl.toString(),
  });
  secondPrisma = new PrismaClient({ adapter: secondAdapter });
  await Promise.all([prisma.$connect(), secondPrisma.$connect()]);
  inventory = new InventoryService(prisma as PrismaService);
  carts = new CartService(
    prisma as PrismaService,
    new PricingService(prisma as PrismaService),
    tokens,
    config,
  );
  secondCarts = new CartService(
    secondPrisma as PrismaService,
    new PricingService(secondPrisma as PrismaService),
    tokens,
    config,
  );
  cleanup = new CartCleanupService(prisma as PrismaService);
  secondCleanup = new CartCleanupService(secondPrisma as PrismaService);

  categoryId = randomUUID();
  await databaseClient.query(
    `INSERT INTO "Category" (
      "id", "name", "slug", "status", "createdAt", "updatedAt"
    ) VALUES ($1, 'Cart category', $2, 'ACTIVE',
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [categoryId, `cart-category-${categoryId}`],
  );
});

afterAll(async () => {
  await Promise.all([
    prisma?.$disconnect().catch(() => undefined),
    secondPrisma?.$disconnect().catch(() => undefined),
  ]);
  await databaseClient?.end().catch(() => undefined);
  if (adminClient && disposableDatabaseName) {
    try {
      await adminClient.query(
        `DROP DATABASE ${quoteIdentifier(disposableDatabaseName)} WITH (FORCE)`,
      );
    } finally {
      await adminClient.end();
    }
  }
});

describe('cart PostgreSQL ownership and integrity', () => {
  it('creates a hashed guest-owned cart', async () => {
    const created = await carts.createGuestCart();
    const stored = await prisma.cart.findUniqueOrThrow({
      where: { publicId: created.cart.cartId },
    });
    expect(stored.guestTokenHash).not.toBeNull();
    expect(Buffer.from(stored.guestTokenHash!).toString('utf8')).not.toContain(
      created.guestToken,
    );
    expect(stored.customerId).toBeNull();
  });

  it('enforces exactly one guest or customer owner', async () => {
    const customerId = randomUUID();
    await databaseClient.query(
      `INSERT INTO "Customer" (
        "id", "firstName", "lastName", "status", "createdAt", "updatedAt"
      ) VALUES ($1, 'Cart', 'Customer', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [customerId],
    );
    const values = [
      [null, null],
      [Buffer.from(tokens.hash(tokens.generate())!), customerId],
    ];
    for (const [hash, owner] of values) {
      await expect(
        databaseClient.query(
          `INSERT INTO "Cart" (
            "id", "publicId", "guestTokenHash", "customerId", "expiresAt",
            "createdAt", "updatedAt"
          ) VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP + INTERVAL '1 day',
            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
          [randomUUID(), randomUUID(), hash, owner],
        ),
      ).rejects.toThrow(/Cart_exactly_one_owner_chk/i);
    }
    await expect(carts.createCustomerCart(customerId)).resolves.toMatchObject({
      currency: 'INR',
      items: [],
    });
  });

  it('enforces one item per cart and variant plus positive quantity', async () => {
    const product = await createProduct();
    const created = await carts.createGuestCart();
    const cartId = await internalCartId(created.cart.cartId);
    await prisma.cartItem.create({
      data: {
        cartId,
        variantId: product.variantId,
        quantity: 1,
      },
    });
    await expect(
      prisma.cartItem.create({
        data: { cartId, variantId: product.variantId, quantity: 1 },
      }),
    ).rejects.toThrow(/unique|CartItem_cartId_variantId_key/i);
    await expect(
      databaseClient.query(
        `INSERT INTO "CartItem" (
          "id", "publicId", "cartId", "variantId", "quantity",
          "createdAt", "updatedAt"
        ) VALUES ($1, $2, $3, $4, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID(), randomUUID(), cartId, product.variantId],
      ),
    ).rejects.toThrow(/CartItem_quantity_positive_chk/i);
  });

  it('preserves historical customer carts and permits one new active cart', async () => {
    const customer = await prisma.customer.create({
      data: { firstName: 'Repeat', lastName: 'Customer' },
    });
    const first = await carts.createCustomerCart(customer.id);
    await databaseClient.query(
      `UPDATE "Cart" SET "status" = 'CHECKED_OUT',
         "checkedOutAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
       WHERE "publicId" = $1`,
      [first.cartId],
    );
    const second = await carts.createCustomerCart(customer.id);
    expect(second.cartId).not.toBe(first.cartId);
    const stored = await prisma.cart.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(stored.map(({ status }) => status)).toEqual([
      'CHECKED_OUT',
      'ACTIVE',
    ]);
  });

  it('returns the single winning active cart under concurrent creation', async () => {
    const customer = await prisma.customer.create({
      data: { firstName: 'Concurrent', lastName: 'Cart' },
    });
    const [first, second] = await Promise.all([
      carts.createCustomerCart(customer.id),
      secondCarts.createCustomerCart(customer.id),
    ]);
    expect(first.cartId).toBe(second.cartId);
    expect(
      await prisma.cart.count({
        where: { customerId: customer.id, status: 'ACTIVE' },
      }),
    ).toBe(1);
  });
});

describe('cart operations, pricing, and inventory separation', () => {
  it.each(['DRAFT', 'ARCHIVED'] as const)(
    'withdraws %s details and current prices from persisted guest and customer lines',
    async (status) => {
      const p = await createProduct({ fixedPrice: 125 });
      const guest = await carts.createGuestCart();
      const customer = await prisma.customer.create({
        data: { firstName: 'Publication', lastName: 'Boundary' },
      });
      await carts.createCustomerCart(customer.id);
      await carts.addItem(guest.guestToken, p.variantId, 1);
      await carts.addCustomerItem(customer.id, p.variantId, 1);
      expect(
        (await carts.getGuestCart(guest.guestToken)).items[0]!.pricing
          .unitPrice,
      ).toBe('125.00');
      expect(
        (await carts.getCustomerCart(customer.id)).items[0]!.pricing.unitPrice,
      ).toBe('125.00');
      await prisma.product.update({
        where: { id: p.productId },
        data: { status },
      });
      for (const result of [
        await carts.getGuestCart(guest.guestToken),
        await carts.getCustomerCart(customer.id),
      ]) {
        expect(result).toMatchObject({
          subtotal: null,
          pricingComplete: false,
          validForCheckoutHandoff: false,
          items: [
            {
              product: null,
              variant: null,
              fulfilmentType: null,
              lineTotal: null,
              pricing: { status: 'UNAVAILABLE', unitPrice: null },
            },
          ],
        });
        for (const field of ['breakdown', 'reason', '125.00', 'CART-'])
          expect(JSON.stringify(result)).not.toContain(field);
      }
      expect(
        await prisma.cartItem.count({ where: { variantId: p.variantId } }),
      ).toBe(2);
    },
  );
  it('supports add, retrieve, update, remove, and clear', async () => {
    const first = await createProduct({ fixedPrice: 125 });
    const second = await createProduct({ fixedPrice: 50 });
    const created = await carts.createGuestCart();
    let cart = await carts.addItem(created.guestToken, first.variantId, 2);
    expect(cart).toMatchObject({ subtotal: '250.00' });
    cart = await carts.getGuestCart(created.guestToken);
    const firstItem = cart.items[0]!;
    cart = await carts.updateItem(created.guestToken, firstItem.itemId, 3);
    expect(cart.subtotal).toBe('375.00');
    await carts.addItem(created.guestToken, second.variantId, 1);
    cart = await carts.removeItem(created.guestToken, firstItem.itemId);
    expect(cart.items).toHaveLength(1);
    cart = await carts.clearCart(created.guestToken);
    expect(cart).toMatchObject({ items: [], subtotal: '0.00' });
  });

  it('scopes authenticated cart access and item mutations to the owning customer', async () => {
    const firstCustomerId = randomUUID();
    const secondCustomerId = randomUUID();
    await databaseClient.query(
      `INSERT INTO "Customer" (
        "id", "firstName", "lastName", "status", "createdAt", "updatedAt"
      ) VALUES
        ($1, 'First', 'Owner', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
        ($2, 'Second', 'Owner', 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [firstCustomerId, secondCustomerId],
    );
    await carts.createCustomerCart(firstCustomerId);
    await carts.createCustomerCart(secondCustomerId);
    const product = await createProduct({ fixedPrice: 125 });
    const firstCart = await carts.addCustomerItem(
      firstCustomerId,
      product.variantId,
      1,
    );
    const itemId = firstCart.items[0]!.itemId;

    await expect(
      carts.updateCustomerItem(secondCustomerId, itemId, 2),
    ).rejects.toThrow('Cart item was not found');
    await expect(carts.getCustomerCart(firstCustomerId)).resolves.toMatchObject(
      { items: [{ itemId, quantity: 1 }] },
    );
  });

  it('never changes inventory or creates reservations or movements', async () => {
    const product = await createProduct({ stock: 8 });
    const before = await inventorySnapshot(product.variantId);
    const created = await carts.createGuestCart();
    let cart = await carts.addItem(created.guestToken, product.variantId, 2);
    await carts.getGuestCart(created.guestToken);
    cart = await carts.updateItem(created.guestToken, cart.items[0]!.itemId, 3);
    await carts.removeItem(created.guestToken, cart.items[0]!.itemId);
    await carts.clearCart(created.guestToken);
    expect(await inventorySnapshot(product.variantId)).toEqual(before);
  });

  it('revalidates stock without reducing the requested quantity', async () => {
    const product = await createProduct({ stock: 2 });
    const created = await carts.createGuestCart();
    await carts.addItem(created.guestToken, product.variantId, 2);
    await inventory.stockOut(product.variantId, 1);
    const cart = await carts.getGuestCart(created.guestToken);
    expect(cart.items[0]).toMatchObject({
      quantity: 2,
      availability: {
        status: 'INSUFFICIENT_STOCK',
        availableQuantity: 1,
      },
    });
  });

  it('does not apply ready-stock checks to made-to-order products', async () => {
    const product = await createProduct({ fulfilmentType: 'MADE_TO_ORDER' });
    const created = await carts.createGuestCart();
    const cart = await carts.addItem(created.guestToken, product.variantId, 10);
    expect(cart.items[0]!.availability).toEqual({
      status: 'AVAILABLE',
      stockCheckApplied: false,
      availableQuantity: null,
    });
  });

  it('marks products that became unavailable without deleting their items', async () => {
    const product = await createProduct();
    const created = await carts.createGuestCart();
    await carts.addItem(created.guestToken, product.variantId, 1);
    await prisma.product.update({
      where: { id: product.productId },
      data: { status: 'ARCHIVED' },
    });
    const cart = await carts.getGuestCart(created.guestToken);
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]!.availability.status).toBe('UNAVAILABLE');
  });

  it('reflects a newly effective metal rate on the next retrieval', async () => {
    await databaseClient.query(
      `INSERT INTO "MetalRate" (
        "id", "metalCategory", "rateAmount", "currencyCode", "basisWeight",
        "basisUnit", "effectiveAt", "recordedAt"
      ) VALUES ($1, 'SILVER', 100, 'INR', 1, 'GRAM',
        CURRENT_TIMESTAMP - INTERVAL '1 day', CURRENT_TIMESTAMP)`,
      [randomUUID()],
    );
    const product = await createProduct({
      pricingMode: 'DYNAMIC',
      metalCategory: 'SILVER',
    });
    const created = await carts.createGuestCart();
    let cart = await carts.addItem(created.guestToken, product.variantId, 1);
    expect(cart.subtotal).toBe('200.00');
    await databaseClient.query(
      `INSERT INTO "MetalRate" (
        "id", "metalCategory", "rateAmount", "currencyCode", "basisWeight",
        "basisUnit", "effectiveAt", "recordedAt"
      ) VALUES ($1, 'SILVER', 150, 'INR', 1, 'GRAM',
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [randomUUID()],
    );
    cart = await carts.getGuestCart(created.guestToken);
    expect(cart.subtotal).toBe('300.00');
  });

  it('rolls back a failed add and retains the previous quantity', async () => {
    const product = await createProduct({ stock: 2 });
    const created = await carts.createGuestCart();
    await carts.addItem(created.guestToken, product.variantId, 1);
    await expect(
      carts.addItem(created.guestToken, product.variantId, 2),
    ).rejects.toThrow(/currently available stock/i);
    const cart = await carts.getGuestCart(created.guestToken);
    expect(cart.items[0]!.quantity).toBe(1);
  });
});

describe('cart concurrency, expiry, and bounded cleanup', () => {
  it('preserves guest read/no-op TTL and customer renewal behaviour', async () => {
    const product = await createProduct();
    const guest = await carts.createGuestCart();
    const guestCart = await carts.addItem(
      guest.guestToken,
      product.variantId,
      1,
    );
    const customer = await prisma.customer.create({
      data: { firstName: 'TTL', lastName: 'Owner' },
    });
    const customerCart = await carts.createCustomerCart(customer.id);
    await carts.addCustomerItem(customer.id, product.variantId, 1);
    await databaseClient.query(
      `UPDATE "Cart" SET "createdAt" = CURRENT_TIMESTAMP - INTERVAL '2 days',
         "expiresAt" = CURRENT_TIMESTAMP + INTERVAL '1 day'
       WHERE "publicId" = ANY($1::uuid[])`,
      [[guestCart.cartId, customerCart.cartId]],
    );
    const guestBefore = await carts.getGuestCart(guest.guestToken);
    expect((await carts.getGuestCart(guest.guestToken)).expiresAt).toBe(
      guestBefore.expiresAt,
    );
    expect(
      (await carts.updateItem(guest.guestToken, guestCart.items[0]!.itemId, 1))
        .expiresAt,
    ).toBe(guestBefore.expiresAt);
    await databaseClient.query(
      `UPDATE "Cart" SET "expiresAt" = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE "publicId" = $1`,
      [customerCart.cartId],
    );
    await expect(carts.getCustomerCart(customer.id)).rejects.toThrow(
      /expired/i,
    );
    const renewed = await carts.createCustomerCart(customer.id);
    expect(renewed).toMatchObject({
      cartId: customerCart.cartId,
      items: [{ quantity: 1 }],
    });
    expect(Date.parse(renewed.expiresAt)).toBeGreaterThan(
      Date.parse(guestBefore.expiresAt),
    );
  });

  it('retains inspection-required additions and rejects zero-stock BOTH without fallback', async () => {
    const inspection = await createProduct({
      pricingMode: 'DYNAMIC',
      metalCategory: 'GOLD_18K',
    });
    const both = await createProduct({ fulfilmentType: 'BOTH', stock: 0 });
    const guest = await carts.createGuestCart();
    const response = await carts.addItem(
      guest.guestToken,
      inspection.variantId,
      1,
    );
    expect(response).toMatchObject({
      maxItemQuantity: 10,
      subtotal: null,
      pricingComplete: false,
      validForCheckoutHandoff: false,
      items: [
        {
          quantity: 1,
          pricing: { status: 'INSPECTION_REQUIRED', unitPrice: null },
        },
      ],
    });
    await expect(
      carts.addItem(guest.guestToken, both.variantId, 1),
    ).rejects.toMatchObject({
      response: { code: 'INSUFFICIENT_STOCK', statusCode: 409 },
    });
    expect(
      await prisma.cartItem.count({ where: { variantId: both.variantId } }),
    ).toBe(0);
  });

  it('cleans a populated expired cart without changing inventory', async () => {
    const product = await createProduct({ stock: 3 });
    const guest = await carts.createGuestCart();
    await carts.addItem(guest.guestToken, product.variantId, 2);
    const before = await inventorySnapshot(product.variantId);
    const cartId = await internalCartId(guest.cart.cartId);
    await databaseClient.query(
      `UPDATE "Cart" SET "createdAt" = CURRENT_TIMESTAMP - INTERVAL '2 days',
         "expiresAt" = CURRENT_TIMESTAMP - INTERVAL '1 day' WHERE "id" = $1`,
      [cartId],
    );
    await cleanup.cleanupExpiredCarts(100, 100);
    expect(await prisma.cart.findUnique({ where: { id: cartId } })).toBeNull();
    expect(await prisma.cartItem.count({ where: { cartId } })).toBe(0);
    expect(await inventorySnapshot(product.variantId)).toEqual(before);
  });

  it.each(['guest', 'customer'] as const)(
    'rolls back a %s mutation when response pricing fails',
    async (owner) => {
      const product = await createProduct({ stock: 3 });
      const customer = await prisma.customer.create({
        data: { firstName: 'Rollback', lastName: 'Owner' },
      });
      const guest = await carts.createGuestCart();
      await carts.createCustomerCart(customer.id);
      const initial =
        owner === 'guest'
          ? await carts.addItem(guest.guestToken, product.variantId, 1)
          : await carts.addCustomerItem(customer.id, product.variantId, 1);
      const storedBefore = await prisma.cart.findUniqueOrThrow({
        where: { publicId: initial.cartId },
        include: { items: true },
      });
      const before = await inventorySnapshot(product.variantId);
      const brokenPricing = new PricingService(prisma as PrismaService);
      vi.spyOn(
        brokenPricing,
        'calculateVariantPriceInTransaction',
      ).mockRejectedValue(new Error('Injected pricing failure'));
      const subject = new CartService(
        prisma as PrismaService,
        brokenPricing,
        tokens,
        config,
      );
      await expect(
        owner === 'guest'
          ? subject.addItem(guest.guestToken, product.variantId, 1)
          : subject.addCustomerItem(customer.id, product.variantId, 1),
      ).rejects.toThrow('Injected pricing failure');
      expect(
        await prisma.cart.findUniqueOrThrow({
          where: { id: storedBefore.id },
          include: { items: true },
        }),
      ).toEqual(storedBefore);
      expect(await inventorySnapshot(product.variantId)).toEqual(before);
    },
  );

  it('serializes concurrent adds of the same variant into one item', async () => {
    const product = await createProduct({ stock: 10 });
    const created = await carts.createGuestCart();
    await Promise.all([
      carts.addItem(created.guestToken, product.variantId, 1),
      secondCarts.addItem(created.guestToken, product.variantId, 1),
    ]);
    const result = await carts.getGuestCart(created.guestToken);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]!.quantity).toBe(2);
  });

  it('serializes concurrent quantity updates without duplicate rows', async () => {
    const product = await createProduct({ stock: 10 });
    const created = await carts.createGuestCart();
    const cart = await carts.addItem(created.guestToken, product.variantId, 1);
    const itemId = cart.items[0]!.itemId;
    await Promise.all([
      carts.updateItem(created.guestToken, itemId, 2),
      secondCarts.updateItem(created.guestToken, itemId, 3),
    ]);
    const result = await carts.getGuestCart(created.guestToken);
    expect(result.items).toHaveLength(1);
    expect([2, 3]).toContain(result.items[0]!.quantity);
  });

  it('keeps update/remove races consistent', async () => {
    const product = await createProduct({ stock: 10 });
    const created = await carts.createGuestCart();
    const cart = await carts.addItem(created.guestToken, product.variantId, 1);
    const itemId = cart.items[0]!.itemId;
    const results = await Promise.allSettled([
      carts.updateItem(created.guestToken, itemId, 2),
      secondCarts.removeItem(created.guestToken, itemId),
    ]);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect((await carts.getGuestCart(created.guestToken)).items).toEqual([]);
  });

  it('rejects an expired cart with the same ownership response', async () => {
    const created = await carts.createGuestCart();
    await databaseClient.query(
      `UPDATE "Cart"
          SET "createdAt" = CURRENT_TIMESTAMP - INTERVAL '2 days',
              "expiresAt" = CURRENT_TIMESTAMP - INTERVAL '1 day'
        WHERE "publicId" = $1`,
      [created.cart.cartId],
    );
    await expect(carts.getGuestCart(created.guestToken)).rejects.toThrow(
      'Cart was not found or has expired',
    );
  });

  it('cleans expired carts in bounded idempotent batches', async () => {
    await cleanup.cleanupExpiredCarts(100, 100);
    const expired = await createExpiredGuestCarts(5);
    const summary = await cleanup.cleanupExpiredCarts(2, 1);
    expect(summary).toMatchObject({
      deletedCount: 2,
      batchCount: 1,
      safetyLimitReached: true,
    });
    const remaining = await prisma.cart.count({
      where: { id: { in: expired.map((cart) => cart.id) } },
    });
    expect(remaining).toBe(3);
    await cleanup.cleanupExpiredCarts(100, 100);
    await expect(cleanup.cleanupExpiredCarts(100, 100)).resolves.toMatchObject({
      deletedCount: 0,
    });
  });

  it('divides cleanup safely across multiple workers', async () => {
    await cleanup.cleanupExpiredCarts(100, 100);
    const expired = await createExpiredGuestCarts(6);
    const summaries = await Promise.all([
      cleanup.cleanupExpiredCarts(2, 10),
      secondCleanup.cleanupExpiredCarts(2, 10),
    ]);
    expect(summaries.reduce((sum, value) => sum + value.deletedCount, 0)).toBe(
      6,
    );
    await expect(
      prisma.cart.count({
        where: { id: { in: expired.map((cart) => cart.id) } },
      }),
    ).resolves.toBe(0);
  });

  it('skips a cart locked by active work and preserves a subsequent mutation', async () => {
    await cleanup.cleanupExpiredCarts(100, 100);
    const expired = await createExpiredGuestCart();
    await databaseClient.query('BEGIN');
    try {
      await databaseClient.query(
        `SELECT "id" FROM "Cart" WHERE "id" = $1 FOR UPDATE`,
        [expired.id],
      );
      await expect(cleanup.cleanupExpiredCarts(100, 1)).resolves.toMatchObject({
        deletedCount: 0,
      });
      await databaseClient.query(
        `UPDATE "Cart"
            SET "expiresAt" = CURRENT_TIMESTAMP + INTERVAL '30 days',
                "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = $1`,
        [expired.id],
      );
      await databaseClient.query('COMMIT');
    } catch (error) {
      await databaseClient.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
    await expect(carts.getGuestCart(expired.token)).resolves.toMatchObject({
      items: [],
    });
  });
});
