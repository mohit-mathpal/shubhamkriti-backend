import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const migrationUrls = [
  '20261103000000_catalogue_pricing',
  '20261103010000_inventory_management',
  '20261103020000_customers_addresses',
  '20261103030000_inventory_reservation_expiry',
  '20261104000000_cart',
  '20261104010000_checkout_order_creation',
].map(
  (migration) =>
    new URL(`../prisma/migrations/${migration}/migration.sql`, import.meta.url),
);

let adminClient: Client;
let databaseClient: Client;
let prismaClient: PrismaClient;
let inventoryService: InventoryService;
let disposableDatabaseName: string;
let categoryId: string;

function getLocalAdminUrl(): URL {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value) {
    throw new Error(
      'TEST_POSTGRES_ADMIN_URL is required and must point to a local disposable PostgreSQL server',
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
  if (!/^[a-z0-9_]+$/.test(identifier)) {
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

async function createVariant(
  fulfilmentType: 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH' = 'READY_TO_SHIP',
): Promise<string> {
  const productId = randomUUID();
  const variantId = randomUUID();
  await inTransaction(async () => {
    await databaseClient.query(
      `INSERT INTO "Product" (
        "id", "categoryId", "name", "slug", "description", "metalCategory",
        "fulfilmentType", "status", "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'Inventory product', $3, 'Inventory test product',
        'GOLD_18K', $4, 'DRAFT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [productId, categoryId, `inventory-product-${productId}`, fulfilmentType],
    );
    await databaseClient.query(
      `INSERT INTO "ProductVariant" (
        "id", "productId", "sku", "netMetalWeight", "weightUnit",
        "isDefault", "isActive", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, 1, 'GRAM', true, true,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [variantId, productId, `INV-${variantId}`],
    );
    await databaseClient.query(
      `INSERT INTO "VariantPricing" (
        "id", "variantId", "pricingMode", "currencyCode", "fixedSellingPrice",
        "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'FIXED', 'INR', 100,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [randomUUID(), variantId],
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
  return variantId;
}

async function stockVariant(quantity: number): Promise<string> {
  const variantId = await createVariant();
  await inventoryService.stockIn(variantId, quantity);
  return variantId;
}

async function reserveOne(variantId: string, milliseconds = 60_000) {
  return inventoryService.reserve({
    variantId,
    quantity: 1,
    referenceType: 'CHECKOUT',
    referenceId: randomUUID(),
    expiresAt: new Date(Date.now() + milliseconds),
  });
}

beforeAll(async () => {
  const adminUrl = getLocalAdminUrl();
  disposableDatabaseName = `shubhamkriti_inventory_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  await adminClient.query(
    `CREATE DATABASE ${quoteIdentifier(disposableDatabaseName)}`,
  );

  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${disposableDatabaseName}`;
  databaseClient = new Client({ connectionString: databaseUrl.toString() });
  await databaseClient.connect();
  for (const migrationUrl of migrationUrls) {
    await databaseClient.query(await readFile(migrationUrl, 'utf8'));
  }

  const adapter = new PrismaPg({ connectionString: databaseUrl.toString() });
  prismaClient = new PrismaClient({ adapter });
  await prismaClient.$connect();
  inventoryService = new InventoryService(prismaClient as PrismaService);

  categoryId = randomUUID();
  await databaseClient.query(
    `INSERT INTO "Category" (
      "id", "name", "slug", "status", "createdAt", "updatedAt"
    ) VALUES ($1, 'Inventory category', $2, 'ACTIVE',
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [categoryId, `inventory-category-${categoryId}`],
  );
});

afterAll(async () => {
  await prismaClient?.$disconnect().catch(() => undefined);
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

describe('inventory PostgreSQL integrity and transactions', () => {
  it('creates inventory for a valid product variant', async () => {
    const variantId = await createVariant();
    await expect(
      inventoryService.createInventory(variantId),
    ).resolves.toMatchObject({
      variantId,
      quantityOnHand: 0,
      quantityReserved: 0,
      availableQuantity: 0,
    });
  });

  it('prevents duplicate inventory records for a variant', async () => {
    const variantId = await createVariant();
    await inventoryService.createInventory(variantId);
    await expect(inventoryService.createInventory(variantId)).rejects.toThrow(
      /Inventory_variantId_key|unique/i,
    );
  });

  it('rejects negative inventory quantities', async () => {
    const variantId = await createVariant();
    await expect(
      databaseClient.query(
        `INSERT INTO "Inventory" (
          "id", "variantId", "quantityOnHand", "quantityReserved",
          "createdAt", "updatedAt"
        ) VALUES ($1, $2, -1, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID(), variantId],
      ),
    ).rejects.toThrow(/Inventory_on_hand_nonnegative_chk/i);
  });

  it('rejects reserved quantity greater than on-hand quantity', async () => {
    const variantId = await createVariant();
    await expect(
      databaseClient.query(
        `INSERT INTO "Inventory" (
          "id", "variantId", "quantityOnHand", "quantityReserved",
          "createdAt", "updatedAt"
        ) VALUES ($1, $2, 1, 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID(), variantId],
      ),
    ).rejects.toThrow(/Inventory_reserved_not_over_on_hand_chk/i);
  });

  it('derives available stock from on-hand minus reserved', async () => {
    const variantId = await stockVariant(3);
    await inventoryService.reserve({
      variantId,
      quantity: 2,
      referenceType: 'CHECKOUT',
      expiresAt: new Date(Date.now() + 60_000),
    });
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 3,
        quantityReserved: 2,
        availableQuantity: 1,
      },
    );
  });

  it('stocks in and records the before and after physical balance', async () => {
    const variantId = await createVariant();
    const balance = await inventoryService.stockIn(variantId, 4);
    expect(balance).toMatchObject({ quantityOnHand: 4, availableQuantity: 4 });
    const movement = await databaseClient.query(
      `SELECT "movementType", "quantity", "quantityBefore", "quantityAfter"
         FROM "InventoryMovement" WHERE "inventoryId" = $1`,
      [balance.id],
    );
    expect(movement.rows).toEqual([
      {
        movementType: 'STOCK_IN',
        quantity: 4,
        quantityBefore: 0,
        quantityAfter: 4,
      },
    ]);
  });

  it('stocks out available physical stock', async () => {
    const variantId = await stockVariant(3);
    await expect(
      inventoryService.stockOut(variantId, 2),
    ).resolves.toMatchObject({
      quantityOnHand: 1,
      availableQuantity: 1,
    });
  });

  it('rejects stock-out beyond available quantity', async () => {
    const variantId = await stockVariant(2);
    await reserveOne(variantId);
    await expect(inventoryService.stockOut(variantId, 2)).rejects.toThrow(
      /insufficient available/i,
    );
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 2,
        quantityReserved: 1,
      },
    );
  });

  it('creates an active reservation and increases reserved stock', async () => {
    const variantId = await stockVariant(2);
    const reservation = await reserveOne(variantId);
    expect(reservation.status).toBe('ACTIVE');
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 2,
        quantityReserved: 1,
        availableQuantity: 1,
      },
    );
  });

  it('rejects reservation beyond available quantity', async () => {
    const variantId = await stockVariant(1);
    await reserveOne(variantId);
    await expect(reserveOne(variantId)).rejects.toThrow(
      /insufficient available/i,
    );
  });

  it('releases an active reservation exactly once', async () => {
    const variantId = await stockVariant(1);
    const reservation = await reserveOne(variantId);
    await expect(
      inventoryService.releaseReservation(reservation.id),
    ).resolves.toMatchObject({ quantityReserved: 0, availableQuantity: 1 });
    const stored = await databaseClient.query(
      `SELECT "status", "releasedAt" FROM "InventoryReservation" WHERE "id" = $1`,
      [reservation.id],
    );
    expect(stored.rows[0]?.status).toBe('RELEASED');
    expect(stored.rows[0]?.releasedAt).toBeInstanceOf(Date);
  });

  it('rejects duplicate reservation release', async () => {
    const variantId = await stockVariant(1);
    const reservation = await reserveOne(variantId);
    await inventoryService.releaseReservation(reservation.id);
    await expect(
      inventoryService.releaseReservation(reservation.id),
    ).rejects.toThrow(/already terminal/i);
  });

  it('consumes a reservation by reducing on-hand and reserved stock', async () => {
    const variantId = await stockVariant(2);
    const reservation = await reserveOne(variantId);
    await expect(
      inventoryService.consumeReservation(reservation.id),
    ).resolves.toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
      availableQuantity: 1,
    });
    const stored = await databaseClient.query(
      `SELECT "status" FROM "InventoryReservation" WHERE "id" = $1`,
      [reservation.id],
    );
    expect(stored.rows[0]?.status).toBe('CONSUMED');
  });

  it('rejects duplicate reservation consumption', async () => {
    const variantId = await stockVariant(1);
    const reservation = await reserveOne(variantId);
    await inventoryService.consumeReservation(reservation.id);
    await expect(
      inventoryService.consumeReservation(reservation.id),
    ).rejects.toThrow(/already terminal/i);
  });

  it('rejects reservation consumption after expiry', async () => {
    const variantId = await stockVariant(1);
    const reservation = await reserveOne(variantId, 500);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await expect(
      inventoryService.consumeReservation(reservation.id),
    ).rejects.toThrow(/expired reservation/i);
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 1,
        quantityReserved: 1,
      },
    );
  });

  it('records separate reserved and physical movement history', async () => {
    const variantId = await stockVariant(1);
    const reservation = await reserveOne(variantId);
    await inventoryService.consumeReservation(reservation.id);
    const history = await databaseClient.query<{ movementType: string }>(
      `SELECT m."movementType"
         FROM "InventoryMovement" m
         JOIN "Inventory" i ON i."id" = m."inventoryId"
        WHERE i."variantId" = $1
        ORDER BY m."createdAt", m."movementType"`,
      [variantId],
    );
    expect(history.rows.map((row) => row.movementType).sort()).toEqual([
      'RESERVATION',
      'RESERVATION_RELEASE',
      'SALE',
      'STOCK_IN',
    ]);
  });

  it('prevents normal update, delete, and truncate of movement history', async () => {
    const variantId = await stockVariant(1);
    const movement = await databaseClient.query<{ id: string }>(
      `SELECT m."id" FROM "InventoryMovement" m
        JOIN "Inventory" i ON i."id" = m."inventoryId"
       WHERE i."variantId" = $1`,
      [variantId],
    );
    const movementId = movement.rows[0]!.id;
    await expect(
      databaseClient.query(
        `UPDATE "InventoryMovement" SET "reason" = 'changed' WHERE "id" = $1`,
        [movementId],
      ),
    ).rejects.toThrow(/append-only/i);
    await expect(
      databaseClient.query(`DELETE FROM "InventoryMovement" WHERE "id" = $1`, [
        movementId,
      ]),
    ).rejects.toThrow(/append-only/i);
    await expect(
      databaseClient.query(`TRUNCATE TABLE "InventoryMovement"`),
    ).rejects.toThrow(/TRUNCATE is forbidden/i);
  });

  it('allows exactly one concurrent reservation for the final unit', async () => {
    const variantId = await stockVariant(1);
    const expiresAt = new Date(Date.now() + 60_000);
    const results = await Promise.allSettled([
      inventoryService.reserve({
        variantId,
        quantity: 1,
        referenceType: 'CHECKOUT',
        referenceId: 'concurrent-a',
        expiresAt,
      }),
      inventoryService.reserve({
        variantId,
        quantity: 1,
        referenceType: 'CHECKOUT',
        referenceId: 'concurrent-b',
        expiresAt,
      }),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 1,
        quantityReserved: 1,
        availableQuantity: 0,
      },
    );
  });

  it('rolls back the balance when movement insertion fails', async () => {
    const variantId = await stockVariant(1);
    const before = await inventoryService.getBalance(variantId);
    const movementsBefore = await databaseClient.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "InventoryMovement" WHERE "inventoryId" = $1`,
      [before.id],
    );
    await expect(
      inventoryService.stockIn(variantId, 1, { actorStaffId: 'not-a-uuid' }),
    ).rejects.toThrow();
    await expect(inventoryService.getBalance(variantId)).resolves.toEqual(
      before,
    );
    const movementsAfter = await databaseClient.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "InventoryMovement" WHERE "inventoryId" = $1`,
      [before.id],
    );
    expect(movementsAfter.rows[0]?.count).toBe(movementsBefore.rows[0]?.count);
    await expect(
      databaseClient.query(
        `UPDATE "Inventory"
            SET "quantityOnHand" = "quantityOnHand" + 1,
                "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = $1`,
        [before.id],
      ),
    ).rejects.toThrow(/requires a matching movement/i);
  });

  it('excludes made-to-order products while allowing ready-to-ship capability', async () => {
    const madeToOrderVariant = await createVariant('MADE_TO_ORDER');
    await expect(
      inventoryService.createInventory(madeToOrderVariant),
    ).rejects.toThrow(/made-to-order variants do not use inventory/i);

    const bothVariant = await createVariant('BOTH');
    await expect(
      inventoryService.stockIn(bothVariant, 1),
    ).resolves.toMatchObject({
      quantityOnHand: 1,
    });
  });
});
