import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import {
  AccessGuardService,
  AdminAuthGuard,
  PermissionGuard,
} from '../src/features/auth/auth.guards.js';
import { InventoryController } from '../src/features/inventory/inventory.controller.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';

describe('Staff inventory adjustments with real PostgreSQL and live guards', () => {
  let f: CatalogueAuthorizationFixture;
  let app: INestApplication;
  let service: InventoryService;
  const base = '/api/v1/admin/inventory/variants';
  const auth = (role = 'ADMIN') => `Bearer ${f.users[role]!.token}`;
  const adjustment = (
    variantId: string,
    body: object = {
      operation: 'ADD',
      quantity: 1,
      reason: 'Stock count correction',
    },
    role = 'ADMIN',
  ) =>
    request(app.getHttpServer())
      .post(`${base}/${variantId}/adjustments`)
      .set('Authorization', auth(role))
      .send(body);
  const history = (variantId: string, query: object = {}) =>
    request(app.getHttpServer())
      .get(`${base}/${variantId}/movements`)
      .set('Authorization', auth())
      .query(query);
  const product = async (
    fulfilmentType:
      'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH' = 'READY_TO_SHIP',
  ) => {
    const result = await f.catalogue.createProduct(
      { ...f.input(), fulfilmentType },
      f.users['ADMIN']!.principal,
    );
    return { ...result, variantId: result.variants[0]!.id };
  };
  const reserve = (variantId: string, quantity = 1) =>
    service.reserve({
      variantId,
      quantity,
      referenceType: 'TEST',
      expiresAt: new Date(Date.now() + 600000),
    });
  const databaseClient = async () => {
    const database = await f.prisma.$queryRaw<
      Array<{ name: string }>
    >`SELECT current_database() AS name`;
    expect(database[0]!.name).toMatch(/^pricing_boundary_[a-f0-9]+$/);
    const url = new URL(process.env.TEST_POSTGRES_ADMIN_URL!);
    url.pathname = `/${database[0]!.name}`;
    const client = new Client({ connectionString: url.href });
    await client.connect();
    return client;
  };
  const observeLockWait = async (
    pattern: string,
    pid: number | null = null,
  ) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const rows = await f.prisma.$queryRaw<Array<{ waiting: boolean }>>`
        SELECT EXISTS (
          SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database()
             AND wait_event_type = 'Lock'
             AND query LIKE ${pattern}
             AND (${pid}::int IS NULL OR pid = ${pid}::int)
        ) AS waiting`;
      if (rows[0]!.waiting) return true;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
  };

  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
    const module = await Test.createTestingModule({
      controllers: [InventoryController],
      providers: [
        InventoryService,
        AdminAuthGuard,
        PermissionGuard,
        { provide: PrismaService, useValue: f.prisma },
        { provide: AccessGuardService, useValue: f.access },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useLogger(false);
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
    service = module.get(InventoryService);
  }, 120000);

  afterAll(async () => {
    await app?.close();
    await f?.close();
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])(
    'initializes atomically and attributes %s from its session',
    async (role) => {
      const p = await product();
      const response = await adjustment(
        p.variantId,
        {
          operation: 'ADD',
          quantity: 4,
          reason: '  Opening stock count  ',
        },
        role,
      )
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(response.body).toMatchObject({
        variantId: p.variantId,
        quantityOnHand: 4,
        quantityReserved: 0,
        availableQuantity: 4,
      });
      const movements = await f.prisma.inventoryMovement.findMany({
        where: { inventoryId: response.body.id },
      });
      expect(movements).toHaveLength(1);
      expect(movements[0]).toMatchObject({
        movementType: 'ADJUSTMENT_IN',
        quantity: 4,
        quantityBefore: 0,
        quantityAfter: 4,
        reason: 'Opening stock count',
        actorStaffId: f.users[role]!.user.id,
        referenceId: null,
        referenceType: null,
      });
    },
  );

  it.each([
    { quantity: 0 },
    { quantity: -1 },
    { quantity: 1.5 },
    { quantity: 2147483648 },
    { quantity: '1' },
    { quantity: true },
    { quantity: null },
    { reason: '' },
    { reason: ' \n\t ' },
    { reason: 'x'.repeat(1001) },
    { reason: 1 },
    { reason: null },
    { operation: 'SALE' },
    { operation: null },
    { actorStaffId: randomUUID() },
    { movementType: 'SALE' },
    { referenceType: 'ORDER' },
    { referenceId: randomUUID() },
    { quantityOnHand: 999 },
    { quantityReserved: 0 },
    { availableQuantity: 999 },
  ])(
    'rejects invalid or client-controlled body fields %j without initializing',
    async (override) => {
      const p = await product();
      await adjustment(p.variantId, {
        operation: 'ADD',
        quantity: 1,
        reason: 'Count correction',
        ...override,
      }).expect(400);
      expect(
        await f.prisma.inventory.findUnique({
          where: { variantId: p.variantId },
        }),
      ).toBeNull();
    },
  );

  it('validates variant identity and rejects deductions before initialization', async () => {
    await adjustment('not-a-uuid').expect(400);
    await adjustment(randomUUID()).expect(404);
    const p = await product();
    await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 1,
      reason: 'Missing physical stock',
    }).expect(409);
    expect(
      await f.prisma.inventory.findUnique({
        where: { variantId: p.variantId },
      }),
    ).toBeNull();
  });

  it('rejects made-to-order stock while permitting BOTH and unpublished inactive variants', async () => {
    const made = await product('MADE_TO_ORDER');
    await adjustment(made.variantId).expect(400);
    expect(
      await f.prisma.inventory.findUnique({
        where: { variantId: made.variantId },
      }),
    ).toBeNull();
    const both = await product('BOTH');
    // DRAFT and inactive are operationally adjustable; publication is independent.
    const inactive = await f.catalogue.saveVariant(
      both.id,
      undefined,
      {
        ...f.input().initialVariant,
        isActive: false,
      },
      f.users['ADMIN']!.principal,
    );
    await adjustment(inactive.id).expect(200);
    await f.catalogue.archiveProduct(both.id, f.users['ADMIN']!.principal);
    await adjustment(inactive.id).expect(200);
    expect((await service.getBalance(inactive.id)).quantityOnHand).toBe(2);
  });

  it('deducts only available quantities and leaves active reservations untouched', async () => {
    const p = await product();
    await adjustment(p.variantId, {
      operation: 'ADD',
      quantity: 10,
      reason: 'Count',
    }).expect(200);
    const reservation = await reserve(p.variantId, 7);
    await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 4,
      reason: 'Damaged stock',
    }).expect(409);
    const result = await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 3,
      reason: 'Damaged stock',
    }).expect(200);
    expect(result.body).toMatchObject({
      quantityOnHand: 7,
      quantityReserved: 7,
      availableQuantity: 0,
    });
    expect(
      await f.prisma.inventoryReservation.findUnique({
        where: { id: reservation.id },
      }),
    ).toMatchObject({ status: 'ACTIVE', quantity: 7 });
    await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 1,
      reason: 'Another count',
    }).expect(409);
  });

  it('serializes concurrent first additions without losing quantities or creating duplicate balances', async () => {
    const p = await product();
    const responses = await Promise.all(
      [2, 3, 4].map((quantity) =>
        adjustment(p.variantId, {
          operation: 'ADD',
          quantity,
          reason: `Delivery of ${quantity}`,
        }),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200,
    ]);
    const balance = await service.getBalance(p.variantId);
    expect(balance.quantityOnHand).toBe(9);
    expect(
      await f.prisma.inventory.count({ where: { variantId: p.variantId } }),
    ).toBe(1);
    const movements = await f.prisma.inventoryMovement.findMany({
      where: { inventoryId: balance.id },
    });
    expect(movements).toHaveLength(3);
    const chain = movements.sort((a, b) => a.quantityBefore - b.quantityBefore);
    expect(chain[0]!.quantityBefore).toBe(0);
    expect(chain[1]!.quantityBefore).toBe(chain[0]!.quantityAfter);
    expect(chain[2]!.quantityBefore).toBe(chain[1]!.quantityAfter);
    expect(chain[2]!.quantityAfter).toBe(9);
  });

  it('allows only one concurrent deduction of the final available unit', async () => {
    const p = await product();
    await adjustment(p.variantId).expect(200);
    const responses = await Promise.all(
      [1, 2].map(() =>
        adjustment(p.variantId, {
          operation: 'DEDUCT',
          quantity: 1,
          reason: 'Physical correction',
        }),
      ),
    );
    expect(
      responses.map((response) => response.status).sort((a, b) => a - b),
    ).toEqual([200, 409]);
    const balance = await service.getBalance(p.variantId);
    expect(balance).toMatchObject({
      quantityOnHand: 0,
      quantityReserved: 0,
      availableQuantity: 0,
    });
    expect(
      await f.prisma.inventoryMovement.count({
        where: { inventoryId: balance.id, movementType: 'ADJUSTMENT_OUT' },
      }),
    ).toBe(1);
  });

  it('waits for the actual PostgreSQL inventory row lock before changing stock', async () => {
    const p = await product();
    await adjustment(p.variantId).expect(200);
    const locker = await databaseClient();
    let settled = false;
    let pending: Promise<{ status: number }> | undefined;
    try {
      await locker.query('BEGIN');
      await locker.query(
        'SELECT "id" FROM "Inventory" WHERE "variantId" = $1 FOR UPDATE',
        [p.variantId],
      );
      pending = adjustment(p.variantId, {
        operation: 'DEDUCT',
        quantity: 1,
        reason: 'Locked correction',
      }).then((response) => {
        settled = true;
        return response;
      });
      expect(await observeLockWait('%Inventory%')).toBe(true);
      expect(settled).toBe(false);
      expect((await service.getBalance(p.variantId)).quantityOnHand).toBe(1);
    } finally {
      try {
        await locker.query('ROLLBACK');
      } finally {
        await locker.end();
        // Drain the request even if an observation assertion failed above.
        await Promise.allSettled(pending ? [pending] : []);
      }
    }
    expect((await pending)!.status).toBe(200);
    expect((await service.getBalance(p.variantId)).quantityOnHand).toBe(0);
  });

  it('blocks a fulfilment conversion behind first ADD and rejects conversion after stock commits', async () => {
    const p = await product();
    const gate = await databaseClient();
    const converter = await databaseClient();
    const pid = (
      await converter.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    ).rows[0]!.pid;
    const gateKey = 606202601;
    let add: Promise<{ status: number }> | undefined;
    let conversion: Promise<{ ok: boolean; message?: string }> | undefined;
    await f.prisma.$executeRawUnsafe(
      `CREATE FUNCTION test_pause_first_stock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${gateKey}); RETURN NEW; END; $$`,
    );
    await f.prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_pause_first_stock AFTER INSERT ON "Inventory" FOR EACH ROW WHEN (NEW."variantId" = '${p.variantId}'::uuid) EXECUTE FUNCTION test_pause_first_stock()`,
    );
    try {
      await gate.query('SELECT pg_advisory_lock($1)', [gateKey]);
      add = adjustment(p.variantId).then((response) => response);
      // The test-only AFTER INSERT gate pauses the actual stock transaction
      // after eligibility and its product SHARE lock, before any commit.
      expect(await observeLockWait('%INSERT INTO "Inventory"%')).toBe(true);
      conversion = converter
        .query('UPDATE "Product" SET "fulfilmentType" = $1 WHERE "id" = $2', [
          'MADE_TO_ORDER',
          p.id,
        ])
        .then(
          () => ({ ok: true }),
          (error: Error) => ({ ok: false, message: error.message }),
        );
      expect(await observeLockWait('%UPDATE "Product"%', pid)).toBe(true);
      await gate.query('SELECT pg_advisory_unlock($1)', [gateKey]);
      expect((await add).status).toBe(200);
      expect(await conversion).toMatchObject({
        ok: false,
        message: expect.stringMatching(
          /product with inventory cannot become made-to-order/i,
        ),
      });
      expect(
        (await service.getOverview(p.variantId)).product.fulfilmentType,
      ).toBe('READY_TO_SHIP');
      expect((await service.getBalance(p.variantId)).quantityOnHand).toBe(1);
    } finally {
      try {
        await gate.query('SELECT pg_advisory_unlock($1)', [gateKey]);
      } finally {
        await gate.end();
        await Promise.allSettled([
          ...(add ? [add] : []),
          ...(conversion ? [conversion] : []),
        ]);
        await converter.end();
        try {
          await f.prisma.$executeRawUnsafe(
            'DROP TRIGGER test_pause_first_stock ON "Inventory"',
          );
        } finally {
          await f.prisma.$executeRawUnsafe(
            'DROP FUNCTION test_pause_first_stock()',
          );
        }
      }
    }
  });

  it('waits for a prior fulfilment conversion and rejects first ADD without inventory or movements', async () => {
    const p = await product();
    const converter = await databaseClient();
    let add: Promise<{ status: number }> | undefined;
    let committed = false;
    try {
      await converter.query('BEGIN');
      await converter.query(
        'UPDATE "Product" SET "fulfilmentType" = $1 WHERE "id" = $2',
        ['MADE_TO_ORDER', p.id],
      );
      // The preflight GET still sees READY_TO_SHIP. The stock transaction must
      // wait and re-read eligibility under its own product lock.
      expect(
        (await service.getOverview(p.variantId)).product.fulfilmentType,
      ).toBe('READY_TO_SHIP');
      add = adjustment(p.variantId).then((response) => response);
      expect(await observeLockWait('%FOR SHARE OF p%')).toBe(true);
      await converter.query('COMMIT');
      committed = true;
      expect((await add).status).toBe(400);
      expect(
        (await service.getOverview(p.variantId)).product.fulfilmentType,
      ).toBe('MADE_TO_ORDER');
      expect(
        await f.prisma.inventory.findUnique({
          where: { variantId: p.variantId },
        }),
      ).toBeNull();
      expect(
        await f.prisma.inventoryMovement.count({
          where: { inventory: { variantId: p.variantId } },
        }),
      ).toBe(0);
    } finally {
      try {
        if (!committed) await converter.query('ROLLBACK');
      } finally {
        await converter.end();
        await Promise.allSettled(add ? [add] : []);
      }
    }
  });

  it('serializes a manual deduction racing reservation creation for the final unit', async () => {
    const p = await product();
    await adjustment(p.variantId).expect(200);
    const [deduction, reservation] = await Promise.all([
      adjustment(p.variantId, {
        operation: 'DEDUCT',
        quantity: 1,
        reason: 'Physical correction',
      }),
      reserve(p.variantId).then(
        (value) => ({ ok: true as const, value }),
        () => ({ ok: false as const }),
      ),
    ]);
    expect(deduction.status === 200 ? !reservation.ok : reservation.ok).toBe(
      true,
    );
    expect([200, 409]).toContain(deduction.status);
    const balance = await service.getBalance(p.variantId);
    expect(balance.availableQuantity).toBe(0);
    expect(balance.quantityOnHand).toBe(reservation.ok ? 1 : 0);
    expect(balance.quantityReserved).toBe(reservation.ok ? 1 : 0);
  });

  it.each(['release', 'consume'] as const)(
    'keeps reserved balances valid when deduction races %s',
    async (transition) => {
      const p = await product();
      await adjustment(p.variantId, {
        operation: 'ADD',
        quantity: 2,
        reason: 'Count',
      }).expect(200);
      const reservation = await reserve(p.variantId);
      const [deduction] = await Promise.all([
        adjustment(p.variantId, {
          operation: 'DEDUCT',
          quantity: 1,
          reason: 'Physical correction',
        }),
        transition === 'release'
          ? service.releaseReservation(reservation.id)
          : service.consumeReservation(reservation.id),
      ]);
      expect(deduction.status).toBe(200);
      expect(await service.getBalance(p.variantId)).toMatchObject({
        quantityOnHand: transition === 'consume' ? 0 : 1,
        quantityReserved: 0,
        availableQuantity: transition === 'consume' ? 0 : 1,
      });
    },
  );

  it('keeps overdue ACTIVE stock reserved until expiry and safely races an adjustment with expiry', async () => {
    const p = await product();
    await adjustment(p.variantId, {
      operation: 'ADD',
      quantity: 2,
      reason: 'Count',
    }).expect(200);
    const expiresAt = new Date(Date.now() + 1500);
    const reservation = await service.reserve({
      variantId: p.variantId,
      quantity: 1,
      referenceType: 'TEST',
      expiresAt,
    });
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, expiresAt.getTime() - Date.now() + 50)),
    );
    await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 2,
      reason: 'Overdue holds still count',
    }).expect(409);
    const [deduction, expiry] = await Promise.all([
      adjustment(p.variantId, {
        operation: 'DEDUCT',
        quantity: 1,
        reason: 'Unreserved piece removed',
      }),
      service.expireReservationBatch(10),
    ]);
    expect(deduction.status).toBe(200);
    expect(expiry.expiredCount).toBe(1);
    expect(await service.getBalance(p.variantId)).toMatchObject({
      quantityOnHand: 1,
      quantityReserved: 0,
      availableQuantity: 1,
    });
    expect(
      await f.prisma.inventoryReservation.findUnique({
        where: { id: reservation.id },
      }),
    ).toMatchObject({ status: 'EXPIRED' });
  });

  it('checks the resulting integer balance under the lock and rolls overflow back', async () => {
    const p = await product();
    await adjustment(p.variantId, {
      operation: 'ADD',
      quantity: 2147483646,
      reason: 'Integer boundary',
    }).expect(200);
    const responses = await Promise.all(
      [1, 2].map(() => adjustment(p.variantId)),
    );
    expect(
      responses.map((response) => response.status).sort((a, b) => a - b),
    ).toEqual([200, 409]);
    const balance = await service.getBalance(p.variantId);
    expect(balance.quantityOnHand).toBe(2147483647);
    expect(
      await f.prisma.inventoryMovement.count({
        where: { inventoryId: balance.id },
      }),
    ).toBe(2);
  });

  it('rolls back failed movement insertion including a newly initialized inventory row', async () => {
    const fresh = await product();
    const existing = await product();
    await adjustment(existing.variantId).expect(200);
    const before = await service.getBalance(existing.variantId);
    await f.prisma.$executeRawUnsafe(
      `CREATE FUNCTION test_reject_staff_adjustment() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."reason" = 'INJECT_MOVEMENT_FAILURE' THEN RAISE EXCEPTION 'Injected movement failure'; END IF; RETURN NEW; END; $$`,
    );
    await f.prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_reject_staff_adjustment BEFORE INSERT ON "InventoryMovement" FOR EACH ROW EXECUTE FUNCTION test_reject_staff_adjustment()`,
    );
    try {
      for (const variantId of [fresh.variantId, existing.variantId]) {
        await adjustment(variantId, {
          operation: 'ADD',
          quantity: 2,
          reason: 'INJECT_MOVEMENT_FAILURE',
        }).expect(500);
      }
      await adjustment(existing.variantId, {
        operation: 'DEDUCT',
        quantity: 1,
        reason: 'INJECT_MOVEMENT_FAILURE',
      }).expect(500);
      expect(
        await f.prisma.inventory.findUnique({
          where: { variantId: fresh.variantId },
        }),
      ).toBeNull();
      expect(await service.getBalance(existing.variantId)).toEqual(before);
      expect(
        await f.prisma.inventoryMovement.count({
          where: { inventoryId: before.id },
        }),
      ).toBe(1);
    } finally {
      await f.prisma.$executeRawUnsafe(
        `DROP TRIGGER test_reject_staff_adjustment ON "InventoryMovement"`,
      );
      await f.prisma.$executeRawUnsafe(
        `DROP FUNCTION test_reject_staff_adjustment()`,
      );
    }
  });

  it('returns complete history with distinct physical and reserved snapshots, filtering and pagination', async () => {
    const p = await product();
    await service.stockIn(p.variantId, 5);
    await service.stockOut(p.variantId, 1);
    await adjustment(p.variantId, {
      operation: 'ADD',
      quantity: 2,
      reason: 'Count',
    }).expect(200);
    await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 1,
      reason: 'Damage',
    }).expect(200);
    const released = await reserve(p.variantId, 2);
    await service.releaseReservation(released.id);
    const consumed = await reserve(p.variantId);
    await service.consumeReservation(consumed.id);
    const all = await history(p.variantId)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(all.body).toMatchObject({ total: 9, page: 1, limit: 20 });
    expect(
      new Set(
        all.body.items.map(
          (item: { movementType: string }) => item.movementType,
        ),
      ),
    ).toEqual(
      new Set([
        'STOCK_IN',
        'STOCK_OUT',
        'ADJUSTMENT_IN',
        'ADJUSTMENT_OUT',
        'RESERVATION',
        'RESERVATION_RELEASE',
        'SALE',
      ]),
    );
    for (const item of all.body.items) {
      const reserved = ['RESERVATION', 'RESERVATION_RELEASE'].includes(
        item.movementType,
      );
      expect(item.balanceType).toBe(reserved ? 'RESERVED' : 'ON_HAND');
      expect(Math.abs(item.quantityAfter - item.quantityBefore)).toBe(
        item.quantity,
      );
      expect(item.createdAt).toEqual(expect.any(String));
      expect(item.actorStaffId).toBe(
        item.movementType.startsWith('ADJUSTMENT_')
          ? f.users['ADMIN']!.user.id
          : null,
      );
    }
    const expected = [...all.body.items].sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    );
    expect(all.body.items).toEqual(expected);
    const pages = await Promise.all(
      [1, 2, 3].map((page) =>
        history(p.variantId, { page, limit: 3 }).expect(200),
      ),
    );
    expect(pages.flatMap((page) => page.body.items)).toEqual(all.body.items);
    const filtered = await history(p.variantId, {
      movementType: 'RESERVATION_RELEASE',
      limit: 1,
    }).expect(200);
    expect(filtered.body.total).toBe(2);
    expect(filtered.body.items[0]).toMatchObject({
      movementType: 'RESERVATION_RELEASE',
      balanceType: 'RESERVED',
      referenceType: 'INVENTORY_RESERVATION',
    });
    expect(
      (await history(p.variantId, { page: 50 }).expect(200)).body,
    ).toMatchObject({ total: 9, items: [] });
    const before = await service.getBalance(p.variantId);
    await history(p.variantId).expect(200);
    expect(await service.getBalance(p.variantId)).toEqual(before);
  });

  it('returns empty history without initializing and rejects unknown variants and invalid filters', async () => {
    const p = await product();
    expect((await history(p.variantId).expect(200)).body).toEqual({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    expect(
      await f.prisma.inventory.findUnique({
        where: { variantId: p.variantId },
      }),
    ).toBeNull();
    await history(randomUUID()).expect(404);
    await history('invalid').expect(400);
    for (const query of [
      { page: 0 },
      { limit: 101 },
      { movementType: 'UNKNOWN' },
      { actorStaffId: randomUUID() },
    ]) {
      await history(p.variantId, query).expect(400);
    }
  });

  it.each(['ADMIN', 'SUPER_ADMIN'])(
    'uses live %s grants without a role-name bypass',
    async (roleCode) => {
      const p = await product();
      const role = await f.prisma.role.findUniqueOrThrow({
        where: { code: roleCode },
      });
      for (const code of ['inventory.adjust', 'inventory.read']) {
        const permission = await f.prisma.permission.findUniqueOrThrow({
          where: { code },
        });
        await f.prisma.rolePermission.delete({
          where: {
            roleId_permissionId: {
              roleId: role.id,
              permissionId: permission.id,
            },
          },
        });
        try {
          await adjustment(p.variantId, undefined, roleCode).expect(403);
          if (code === 'inventory.adjust') {
            await request(app.getHttpServer())
              .get(`${base}/${p.variantId}/movements`)
              .set('Authorization', auth(roleCode))
              .expect(200);
          }
        } finally {
          await f.prisma.rolePermission.create({
            data: { roleId: role.id, permissionId: permission.id },
          });
        }
      }
      expect(
        await f.prisma.inventory.findUnique({
          where: { variantId: p.variantId },
        }),
      ).toBeNull();
    },
  );

  it('rejects unauthenticated, unsupported-role, revoked-session and blocked-user writes', async () => {
    const p = await product();
    const body = { operation: 'ADD', quantity: 1, reason: 'Count' };
    await request(app.getHttpServer())
      .post(`${base}/${p.variantId}/adjustments`)
      .send(body)
      .expect(401);
    await adjustment(p.variantId, body, 'INVENTORY_MANAGER').expect(403);
    for (const blocked of [false, true]) {
      const staff = await f.staff(['ADMIN']);
      if (blocked) {
        await f.prisma.adminUser.update({
          where: { id: staff.user.id },
          data: { status: 'BLOCKED' },
        });
      } else {
        await f.prisma.authSession.update({
          where: { id: staff.session.id },
          data: { revokedAt: new Date() },
        });
      }
      await request(app.getHttpServer())
        .post(`${base}/${p.variantId}/adjustments`)
        .set('Authorization', `Bearer ${staff.token}`)
        .send(body)
        .expect(401);
    }
    expect(
      await f.prisma.inventory.findUnique({
        where: { variantId: p.variantId },
      }),
    ).toBeNull();
  });

  it('exposes adjusted public availability on subsequent catalogue and product requests', async () => {
    const p = await product();
    await f.catalogue.updateProduct(
      p.id,
      { status: 'ACTIVE' },
      f.users['ADMIN']!.principal,
    );
    const read = async () => {
      const detail = await request(f.app.getHttpServer())
        .get(`/api/v1/catalogue/products/${p.slug}`)
        .expect(200);
      const list = await request(f.app.getHttpServer())
        .get('/api/v1/catalogue/products')
        .query({ search: p.slug })
        .expect(200);
      const listed = list.body.items.find(
        (item: { id: string }) => item.id === p.id,
      );
      return [
        detail.body.variants[0].availability,
        listed.variants[0].availability,
      ];
    };
    expect((await read()).map((value) => value.status)).toEqual([
      'OUT_OF_STOCK',
      'OUT_OF_STOCK',
    ]);
    await adjustment(p.variantId, {
      operation: 'ADD',
      quantity: 3,
      reason: 'New delivery',
    }).expect(200);
    expect((await read()).map((value) => value.availableQuantity)).toEqual([
      3, 3,
    ]);
    await reserve(p.variantId);
    await adjustment(p.variantId, {
      operation: 'DEDUCT',
      quantity: 2,
      reason: 'Damaged pieces',
    }).expect(200);
    expect((await read()).map((value) => value.status)).toEqual([
      'OUT_OF_STOCK',
      'OUT_OF_STOCK',
    ]);
    expect((await service.getBalance(p.variantId)).quantityReserved).toBe(1);
  });
});
