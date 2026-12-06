import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { InventoryExpiryService } from '../src/features/inventory/inventory-expiry.service.js';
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
let secondPrismaClient: PrismaClient;
let inventoryService: InventoryService;
let secondInventoryService: InventoryService;
let expiryService: InventoryExpiryService;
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

async function createVariant(): Promise<string> {
  const productId = randomUUID();
  const variantId = randomUUID();
  await inTransaction(async () => {
    await databaseClient.query(
      `INSERT INTO "Product" (
        "id", "categoryId", "name", "slug", "description", "metalCategory",
        "fulfilmentType", "status", "createdAt", "updatedAt"
      ) VALUES ($1, $2, 'Expiry product', $3, 'Expiry test product',
        'GOLD_18K', 'READY_TO_SHIP', 'DRAFT', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [productId, categoryId, `expiry-product-${productId}`],
    );
    await databaseClient.query(
      `INSERT INTO "ProductVariant" (
        "id", "productId", "sku", "netMetalWeight", "weightUnit",
        "isDefault", "isActive", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, 1, 'GRAM', true, true,
        CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [variantId, productId, `EXP-${variantId}`],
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

async function stockVariant(quantity = 1): Promise<string> {
  const variantId = await createVariant();
  await inventoryService.stockIn(variantId, quantity);
  return variantId;
}

async function futureDatabaseTime(milliseconds = 300): Promise<Date> {
  const result = await databaseClient.query<{ target: Date }>(
    `SELECT clock_timestamp() + ($1 * interval '1 millisecond') AS target`,
    [milliseconds],
  );
  return result.rows[0]!.target;
}

async function waitUntilDatabaseTime(target: Date): Promise<void> {
  await databaseClient.query('SELECT pg_sleep_until($1::timestamptz)', [
    target,
  ]);
}

async function reserve(variantId: string, expiresAt: Date, quantity = 1) {
  return inventoryService.reserve({
    variantId,
    quantity,
    referenceType: 'CHECKOUT',
    referenceId: randomUUID(),
    expiresAt,
  });
}

async function createExpiredReservation(variantId: string, quantity = 1) {
  const expiresAt = await futureDatabaseTime();
  const reservation = await reserve(variantId, expiresAt, quantity);
  await waitUntilDatabaseTime(expiresAt);
  return reservation;
}

async function reservationStatus(id: string): Promise<string> {
  const result = await databaseClient.query<{ status: string }>(
    `SELECT "status" FROM "InventoryReservation" WHERE "id" = $1`,
    [id],
  );
  return result.rows[0]!.status;
}

async function releaseMovementCount(id: string): Promise<number> {
  const result = await databaseClient.query<{ count: number }>(
    `SELECT count(*)::int AS count
       FROM "InventoryMovement"
      WHERE "movementType" = 'RESERVATION_RELEASE'
        AND "referenceType" = 'INVENTORY_RESERVATION'
        AND "referenceId" = $1`,
    [id],
  );
  return result.rows[0]!.count;
}

async function failOperation(
  kind: 'movement' | 'reservation' | 'inventory',
  targetId: string,
): Promise<void> {
  await databaseClient.query(
    `INSERT INTO "_ExpiryFailure" ("kind", "targetId") VALUES ($1, $2)`,
    [kind, targetId],
  );
}

beforeAll(async () => {
  const adminUrl = getLocalAdminUrl();
  disposableDatabaseName = `shubhamkriti_expiry_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  const version = await adminClient.query<{ version: number }>(
    `SELECT current_setting('server_version_num')::int / 10000 AS version`,
  );
  if (version.rows[0]!.version !== 18) {
    throw new Error('Inventory expiry integration tests require PostgreSQL 18');
  }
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

  await databaseClient.query(`
    CREATE TABLE "_ExpiryFailure" (
      "kind" text PRIMARY KEY,
      "targetId" uuid NOT NULL
    );

    CREATE FUNCTION "test_fail_expiry_operation"()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target uuid;
    BEGIN
      SELECT "targetId" INTO target FROM "_ExpiryFailure"
       WHERE "kind" = TG_ARGV[0];
      IF target IS NULL THEN
        RETURN NEW;
      END IF;
      IF (TG_ARGV[0] = 'movement'
            AND to_jsonb(NEW) ->> 'referenceId' = target::text)
         OR (TG_ARGV[0] IN ('reservation', 'inventory')
            AND to_jsonb(NEW) ->> 'id' = target::text) THEN
        RAISE EXCEPTION 'injected expiry % failure', TG_ARGV[0];
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER "test_expiry_movement_failure_trg"
    BEFORE INSERT ON "InventoryMovement" FOR EACH ROW
    EXECUTE FUNCTION "test_fail_expiry_operation"('movement');
    CREATE TRIGGER "test_expiry_reservation_failure_trg"
    BEFORE UPDATE ON "InventoryReservation" FOR EACH ROW
    EXECUTE FUNCTION "test_fail_expiry_operation"('reservation');
    CREATE TRIGGER "test_expiry_inventory_failure_trg"
    BEFORE UPDATE ON "Inventory" FOR EACH ROW
    EXECUTE FUNCTION "test_fail_expiry_operation"('inventory');
  `);

  const adapter = new PrismaPg({ connectionString: databaseUrl.toString() });
  prismaClient = new PrismaClient({ adapter });
  await prismaClient.$connect();
  inventoryService = new InventoryService(prismaClient as PrismaService);
  expiryService = new InventoryExpiryService(inventoryService);
  const secondAdapter = new PrismaPg({
    connectionString: databaseUrl.toString(),
  });
  secondPrismaClient = new PrismaClient({ adapter: secondAdapter });
  await secondPrismaClient.$connect();
  secondInventoryService = new InventoryService(
    secondPrismaClient as PrismaService,
  );

  categoryId = randomUUID();
  await databaseClient.query(
    `INSERT INTO "Category" (
      "id", "name", "slug", "status", "createdAt", "updatedAt"
    ) VALUES ($1, 'Expiry category', $2, 'ACTIVE',
      CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    [categoryId, `expiry-category-${categoryId}`],
  );
});

afterEach(async () => {
  await databaseClient.query(`DELETE FROM "_ExpiryFailure"`);
});

afterAll(async () => {
  await secondPrismaClient?.$disconnect().catch(() => undefined);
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

describe('inventory reservation expiry eligibility', () => {
  it('expires an ACTIVE reservation after its database expiry time', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);

    await expect(inventoryService.expireReservationBatch(100)).resolves.toEqual(
      { inspectedCount: 1, expiredCount: 1, skippedCount: 0 },
    );
    expect(await reservationStatus(reservation.id)).toBe('EXPIRED');
  });

  it('leaves a future ACTIVE reservation untouched', async () => {
    const variantId = await stockVariant();
    const reservation = await reserve(
      variantId,
      await futureDatabaseTime(3_600_000),
    );

    await expect(inventoryService.expireReservationBatch(100)).resolves.toEqual(
      { inspectedCount: 0, expiredCount: 0, skippedCount: 0 },
    );
    expect(await reservationStatus(reservation.id)).toBe('ACTIVE');
  });

  it('treats the database-time expiry boundary as eligible', async () => {
    const variantId = await stockVariant();
    const expiresAt = await futureDatabaseTime();
    const reservation = await reserve(variantId, expiresAt);
    await waitUntilDatabaseTime(expiresAt);

    const result = await inventoryService.expireReservationBatch(1);

    expect(result.expiredCount).toBe(1);
    expect(await reservationStatus(reservation.id)).toBe('EXPIRED');
  });

  it('does not process a RELEASED reservation', async () => {
    const variantId = await stockVariant();
    const expiresAt = await futureDatabaseTime();
    const reservation = await reserve(variantId, expiresAt);
    await inventoryService.releaseReservation(reservation.id);
    await waitUntilDatabaseTime(expiresAt);

    expect(
      (await inventoryService.expireReservationBatch(100)).expiredCount,
    ).toBe(0);
    expect(await reservationStatus(reservation.id)).toBe('RELEASED');
  });

  it('does not process a CONSUMED reservation', async () => {
    const variantId = await stockVariant();
    const expiresAt = await futureDatabaseTime();
    const reservation = await reserve(variantId, expiresAt);
    await inventoryService.consumeReservation(reservation.id);
    await waitUntilDatabaseTime(expiresAt);

    expect(
      (await inventoryService.expireReservationBatch(100)).expiredCount,
    ).toBe(0);
    expect(await reservationStatus(reservation.id)).toBe('CONSUMED');
  });

  it('retains the non-null expiry guarantee in the actual database', async () => {
    const column = await databaseClient.query<{ isNullable: string }>(
      `SELECT is_nullable AS "isNullable"
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'InventoryReservation'
          AND column_name = 'expiresAt'`,
    );

    expect(column.rows[0]!.isNullable).toBe('NO');
  });
});

describe('inventory reservation expiry atomicity', () => {
  it('releases exactly the reserved quantity without changing on-hand stock', async () => {
    const variantId = await stockVariant(5);
    const reservation = await createExpiredReservation(variantId, 3);
    const before = await inventoryService.getBalance(variantId);

    await inventoryService.expireReservationBatch(100);

    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 5,
        quantityReserved: 0,
        availableQuantity: 5,
      },
    );
    expect(before).toMatchObject({
      quantityOnHand: 5,
      quantityReserved: 3,
      availableQuantity: 2,
    });
    expect(await reservationStatus(reservation.id)).toBe('EXPIRED');
  });

  it('writes exactly one release movement with existing metadata semantics', async () => {
    const variantId = await stockVariant(2);
    const reservation = await createExpiredReservation(variantId, 2);

    await inventoryService.expireReservationBatch(100);
    const movement = await databaseClient.query(
      `SELECT "movementType", "quantity", "quantityBefore", "quantityAfter",
              "referenceType", "referenceId", "reason"
         FROM "InventoryMovement"
        WHERE "movementType" = 'RESERVATION_RELEASE'
          AND "referenceId" = $1`,
      [reservation.id],
    );

    expect(movement.rows).toEqual([
      {
        movementType: 'RESERVATION_RELEASE',
        quantity: 2,
        quantityBefore: 2,
        quantityAfter: 0,
        referenceType: 'INVENTORY_RESERVATION',
        referenceId: reservation.id,
        reason: 'Expired checkout reservation released',
      },
    ]);
  });

  it('rolls back status and balance when movement insertion fails, then retries', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);
    await failOperation('movement', reservation.id);

    await expect(inventoryService.expireReservationBatch(100)).resolves.toEqual(
      {
        inspectedCount: 1,
        expiredCount: 0,
        skippedCount: 1,
        failedReservationIds: [reservation.id],
      },
    );
    expect(await reservationStatus(reservation.id)).toBe('ACTIVE');
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 1,
        quantityReserved: 1,
      },
    );
    expect(await releaseMovementCount(reservation.id)).toBe(0);

    await databaseClient.query(`DELETE FROM "_ExpiryFailure"`);
    await expect(inventoryService.expireReservationBatch(100)).resolves.toEqual(
      { inspectedCount: 1, expiredCount: 1, skippedCount: 0 },
    );
  });

  it('rolls back the inventory change when the status update fails', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);
    await failOperation('reservation', reservation.id);

    await expect(inventoryService.expireReservationBatch(100)).resolves.toEqual(
      {
        inspectedCount: 1,
        expiredCount: 0,
        skippedCount: 1,
        failedReservationIds: [reservation.id],
      },
    );
    expect(await reservationStatus(reservation.id)).toBe('ACTIVE');
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityReserved: 1,
      },
    );

    await databaseClient.query(`DELETE FROM "_ExpiryFailure"`);
    await inventoryService.expireReservationBatch(100);
  });

  it('does not mark a reservation expired when the balance update fails', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);
    const balance = await inventoryService.getBalance(variantId);
    await failOperation('inventory', balance.id);

    await expect(inventoryService.expireReservationBatch(100)).resolves.toEqual(
      {
        inspectedCount: 1,
        expiredCount: 0,
        skippedCount: 1,
        failedReservationIds: [reservation.id],
      },
    );
    expect(await reservationStatus(reservation.id)).toBe('ACTIVE');
    expect(await releaseMovementCount(reservation.id)).toBe(0);

    await databaseClient.query(`DELETE FROM "_ExpiryFailure"`);
    await inventoryService.expireReservationBatch(100);
  });

  it('isolates one failed reservation while unrelated reservations expire', async () => {
    const firstVariant = await stockVariant();
    const secondVariant = await stockVariant();
    const firstTarget = await futureDatabaseTime(400);
    const first = await reserve(firstVariant, firstTarget);
    const secondTarget = new Date(firstTarget.getTime() + 200);
    const second = await reserve(secondVariant, secondTarget);
    await waitUntilDatabaseTime(secondTarget);
    await failOperation('movement', first.id);

    await expect(inventoryService.expireReservationBatch(2)).resolves.toEqual({
      inspectedCount: 2,
      expiredCount: 1,
      skippedCount: 1,
      failedReservationIds: [first.id],
    });
    expect(await reservationStatus(first.id)).toBe('ACTIVE');
    expect(await reservationStatus(second.id)).toBe('EXPIRED');
    expect(await releaseMovementCount(first.id)).toBe(0);
    expect(await releaseMovementCount(second.id)).toBe(1);

    await databaseClient.query(`DELETE FROM "_ExpiryFailure"`);
    expect(
      (await inventoryService.expireReservationBatch(100)).expiredCount,
    ).toBe(1);
  });
});

describe('inventory reservation expiry concurrency', () => {
  it('lets multiple worker instances expire the same reservation exactly once', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);

    const results = await Promise.all([
      inventoryService.expireReservationBatch(1),
      secondInventoryService.expireReservationBatch(1),
    ]);

    expect(results.reduce((sum, result) => sum + result.expiredCount, 0)).toBe(
      1,
    );
    expect(await releaseMovementCount(reservation.id)).toBe(1);
    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityReserved: 0,
      },
    );
  });

  it('lets concurrent workers progress on different reservations', async () => {
    const firstVariant = await stockVariant();
    const secondVariant = await stockVariant();
    const target = await futureDatabaseTime(500);
    const first = await reserve(firstVariant, target);
    const second = await reserve(secondVariant, target);
    await waitUntilDatabaseTime(target);

    const results = await Promise.all([
      inventoryService.expireReservationBatch(1),
      secondInventoryService.expireReservationBatch(1),
    ]);

    expect(results.reduce((sum, result) => sum + result.expiredCount, 0)).toBe(
      2,
    );
    expect(await reservationStatus(first.id)).toBe('EXPIRED');
    expect(await reservationStatus(second.id)).toBe('EXPIRED');
  });

  it('resolves manual release racing expiry to one terminal release', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);

    await Promise.allSettled([
      inventoryService.releaseReservation(reservation.id),
      inventoryService.expireReservationBatch(1),
    ]);

    expect(['RELEASED', 'EXPIRED']).toContain(
      await reservationStatus(reservation.id),
    );
    expect(await releaseMovementCount(reservation.id)).toBe(1);
  });

  it('resolves consumption racing expiry to one valid terminal transition', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);

    await Promise.allSettled([
      inventoryService.consumeReservation(reservation.id),
      inventoryService.expireReservationBatch(1),
    ]);

    // If consumption held the row lock long enough to be skipped and then
    // rejected because the reservation was expired, the next worker attempt
    // performs the valid terminal transition.
    await inventoryService.expireReservationBatch(1);

    expect(['CONSUMED', 'EXPIRED']).toContain(
      await reservationStatus(reservation.id),
    );
    expect(await releaseMovementCount(reservation.id)).toBe(1);
    const balance = await inventoryService.getBalance(variantId);
    expect(balance.quantityReserved).toBe(0);
    expect(balance.quantityOnHand).toBeGreaterThanOrEqual(0);
  });

  it('does not underflow reserved stock when concurrent batches share a balance', async () => {
    const variantId = await stockVariant(4);
    const target = await futureDatabaseTime(500);
    const reservations = await Promise.all([
      reserve(variantId, target),
      reserve(variantId, target),
      reserve(variantId, target),
      reserve(variantId, target),
    ]);
    await waitUntilDatabaseTime(target);

    await Promise.all([
      inventoryService.expireReservationBatch(2),
      inventoryService.expireReservationBatch(2),
    ]);

    await expect(inventoryService.getBalance(variantId)).resolves.toMatchObject(
      {
        quantityOnHand: 4,
        quantityReserved: 0,
        availableQuantity: 4,
      },
    );
    for (const reservation of reservations) {
      expect(await releaseMovementCount(reservation.id)).toBe(1);
    }
  });
});

describe('inventory reservation expiry batching and regression', () => {
  it('respects batch size and processes later batches', async () => {
    const variantId = await stockVariant(5);
    const target = await futureDatabaseTime(700);
    const reservations = [];
    for (let index = 0; index < 5; index += 1) {
      reservations.push(await reserve(variantId, target));
    }
    await waitUntilDatabaseTime(target);

    const first = await inventoryService.expireReservationBatch(2);
    expect(first).toEqual({
      inspectedCount: 2,
      expiredCount: 2,
      skippedCount: 0,
    });
    const statuses: string[] = [];
    for (const reservation of reservations) {
      statuses.push(await reservationStatus(reservation.id));
    }
    expect(statuses.filter((status) => status === 'EXPIRED')).toHaveLength(2);
    expect(statuses.filter((status) => status === 'ACTIVE')).toHaveLength(3);

    const summary = await expiryService.expireEligibleReservations(2, 10);
    expect(summary).toMatchObject({
      inspectedCount: 3,
      expiredCount: 3,
      batchCount: 2,
      safetyLimitReached: false,
    });
  });

  it('stops at max batches and a later invocation resumes remaining work', async () => {
    const variantId = await stockVariant(5);
    const target = await futureDatabaseTime(700);
    for (let index = 0; index < 5; index += 1) {
      await reserve(variantId, target);
    }
    await waitUntilDatabaseTime(target);

    const limited = await expiryService.expireEligibleReservations(2, 1);
    expect(limited).toMatchObject({
      inspectedCount: 2,
      expiredCount: 2,
      batchCount: 1,
      safetyLimitReached: true,
    });

    const resumed = await expiryService.expireEligibleReservations(2, 10);
    expect(resumed).toMatchObject({
      inspectedCount: 3,
      expiredCount: 3,
      batchCount: 2,
    });
  });

  it('does not let a repeatedly failing oldest reservation starve later work', async () => {
    const failingVariant = await stockVariant();
    const laterVariant = await stockVariant();
    const firstTarget = await futureDatabaseTime(400);
    const failing = await reserve(failingVariant, firstTarget);
    const laterTarget = new Date(firstTarget.getTime() + 200);
    const later = await reserve(laterVariant, laterTarget);
    await waitUntilDatabaseTime(laterTarget);
    await failOperation('movement', failing.id);

    await expect(
      expiryService.expireEligibleReservations(1, 3),
    ).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 2,
        expiredCount: 1,
        skippedCount: 1,
        batchCount: 2,
        safetyLimitReached: false,
      }),
    );
    expect(await reservationStatus(failing.id)).toBe('ACTIVE');
    expect(await reservationStatus(later.id)).toBe('EXPIRED');

    await expect(
      expiryService.expireEligibleReservations(1, 2),
    ).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 1,
        expiredCount: 0,
        skippedCount: 1,
      }),
    );
    expect(await reservationStatus(failing.id)).toBe('ACTIVE');

    await databaseClient.query(`DELETE FROM "_ExpiryFailure"`);
    expect(
      (await expiryService.expireEligibleReservations(1, 2)).expiredCount,
    ).toBe(1);
    expect(await releaseMovementCount(failing.id)).toBe(1);
  });

  it('exits cleanly when no eligible reservations exist', async () => {
    await expect(
      expiryService.expireEligibleReservations(10, 2),
    ).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 0,
        expiredCount: 0,
        skippedCount: 0,
        batchCount: 0,
        safetyLimitReached: false,
      }),
    );
  });

  it('keeps manual release and consumption semantics unchanged', async () => {
    const releaseVariant = await stockVariant();
    const consumeVariant = await stockVariant();
    const future = await futureDatabaseTime(60_000);
    const released = await reserve(releaseVariant, future);
    const consumed = await reserve(consumeVariant, future);

    await inventoryService.releaseReservation(released.id);
    await inventoryService.consumeReservation(consumed.id);

    expect(await reservationStatus(released.id)).toBe('RELEASED');
    expect(await reservationStatus(consumed.id)).toBe('CONSUMED');
    expect(await releaseMovementCount(released.id)).toBe(1);
    expect(await releaseMovementCount(consumed.id)).toBe(1);
  });

  it('preserves append-only movement history', async () => {
    const variantId = await stockVariant();
    const reservation = await createExpiredReservation(variantId);
    await inventoryService.expireReservationBatch(100);
    const movement = await databaseClient.query<{ id: string }>(
      `SELECT "id" FROM "InventoryMovement"
        WHERE "movementType" = 'RESERVATION_RELEASE' AND "referenceId" = $1`,
      [reservation.id],
    );

    await expect(
      databaseClient.query(
        `UPDATE "InventoryMovement" SET "reason" = 'changed' WHERE "id" = $1`,
        [movement.rows[0]!.id],
      ),
    ).rejects.toThrow(/append-only/i);
    await expect(
      databaseClient.query(`DELETE FROM "InventoryMovement" WHERE "id" = $1`, [
        movement.rows[0]!.id,
      ]),
    ).rejects.toThrow(/append-only/i);
  });

  it('installs the partial ACTIVE expiry discovery index', async () => {
    const index = await databaseClient.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname = 'InventoryReservation_active_expiresAt_id_idx'`,
    );

    expect(index.rows[0]!.indexdef).toContain(
      `WHERE (status = 'ACTIVE'::"InventoryReservationStatus")`,
    );
  });
});
