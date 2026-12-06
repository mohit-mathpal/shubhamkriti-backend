import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import request from 'supertest';
import { EnvironmentVariables } from '../src/config/environment.validation.js';
import {
  Prisma,
  PrismaClient,
  type MetalCategory,
  type WeightUnit,
} from '../src/generated/prisma/client.js';
import { AuditService } from '../src/features/auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../src/features/auth/auth.types.js';
import { syncRbacDefinitions } from '../src/features/auth/rbac-seed.js';
import { TokenService } from '../src/features/auth/token.service.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CatalogueService } from '../src/features/catalogue/catalogue.service.js';
import { CheckoutService } from '../src/features/checkout/checkout.service.js';
import { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import {
  CreateMetalRateDto,
  ListMetalRatesDto,
} from '../src/features/metal-rates/metal-rates.dto.js';
import { MetalRatesModule } from '../src/features/metal-rates/metal-rates.module.js';
import { MetalRatesService } from '../src/features/metal-rates/metal-rates.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const databaseName = `phase4b_${randomUUID().replaceAll('-', '')}`;
const base = '/api/v1/admin/metal-rates';
const context = {
  ipAddress: '127.0.0.1',
  userAgent: 'metal-rates-integration',
  deviceInfo: null,
};
const configuration = {
  JWT_ACCESS_SECRET: 'metal-rates-test-secret-at-least-32-characters',
  JWT_ISSUER: 'metal-rates-tests',
  JWT_AUDIENCE: 'metal-rates-tests',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  OTP_DELIVERY_ADAPTER: 'development',
  PASSWORD_RESET_DELIVERY_ADAPTER: 'development',
  CART_TTL_DAYS: 30,
  CART_MAX_ITEM_QUANTITY: 10,
  CHECKOUT_RESERVATION_TTL_MINUTES: 15,
  CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: 15,
};
let admin: Client;
let prisma: PrismaClient;
let app: INestApplication;
let rates: MetalRatesService;
let pricing: PricingService;
let actor: AuthenticatedPrincipal;
let token: string;
let readerToken: string;
let unsupportedToken: string;
let categoryId: string;
let catalogue: CatalogueService;

function input(
  overrides: Partial<CreateMetalRateDto> = {},
): CreateMetalRateDto {
  return {
    metalCategory: 'GOLD_18K',
    rateAmount: '7500.123456',
    basisWeight: '1',
    basisUnit: 'GRAM',
    effectiveAt: '2020-01-01T00:00:00.000Z',
    ...overrides,
  };
}
function create(overrides: Partial<CreateMetalRateDto> = {}) {
  return rates.create(input(overrides), actor, context);
}
async function dbNow(): Promise<Date> {
  const [row] = await prisma.$queryRaw<
    { now: Date }[]
  >`SELECT date_trunc('milliseconds', CURRENT_TIMESTAMP) AT TIME ZONE 'UTC' AS now`;
  return row!.now;
}

function recordsAt(
  effectiveAt: string,
  metalCategory: MetalCategory = 'GOLD_18K',
) {
  return prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT "id" FROM "MetalRate"
    WHERE "effectiveAt" = CAST(${effectiveAt} AS timestamptz)
      AND "metalCategory" = CAST(${metalCategory} AS "MetalCategory")
  `);
}

beforeAll(async () => {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value)
    throw new Error(
      'TEST_POSTGRES_ADMIN_URL is required for disposable local PostgreSQL 18',
    );
  const url = new URL(value);
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  ) {
    throw new Error('Metal rate tests refuse non-loopback databases');
  }
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const version = await admin.query<{ version: number }>(
    "SELECT current_setting('server_version_num')::int / 10000 AS version",
  );
  if (version.rows[0]!.version !== 18)
    throw new Error('PostgreSQL 18 required');
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  // Exercise Admin date persistence independently of the server's UTC default.
  await admin.query(
    `ALTER DATABASE "${databaseName}" SET timezone TO 'Asia/Calcutta'`,
  );
  url.pathname = `/${databaseName}`;
  // Deploy the actual migration chain into a fresh disposable database. URLs are
  // passed through the environment, never command arguments or test output.
  execFileSync(
    process.execPath,
    [
      fileURLToPath(
        new URL('../node_modules/prisma/build/index.js', import.meta.url),
      ),
      'migrate',
      'deploy',
    ],
    {
      cwd: fileURLToPath(new URL('../', import.meta.url)),
      env: {
        ...process.env,
        DIRECT_URL: url.toString(),
        DATABASE_URL: url.toString(),
      },
      windowsHide: true,
      stdio: 'pipe',
      timeout: 60000,
    },
  );
  prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url.toString() }),
  });
  const service = prisma as unknown as PrismaService;
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => configuration],
      }),
      MetalRatesModule,
    ],
  })
    .overrideProvider(PrismaService)
    .useValue(service)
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
  rates = module.get(MetalRatesService);
  pricing = module.get(PricingService);
  await syncRbacDefinitions(prisma);
  const role = await prisma.role.findUniqueOrThrow({
    where: { code: 'SUPER_ADMIN' },
    include: { permissions: { include: { permission: true } } },
  });
  const staff = await prisma.adminUser.create({
    data: {
      email: 'metal-rates@test.local',
      name: 'Rate manager',
      passwordHash: 'unused-test-hash',
      roles: { create: { roleId: role.id } },
    },
  });
  const session = await prisma.authSession.create({
    data: {
      subjectType: 'ADMIN',
      adminUserId: staff.id,
      refreshTokenHash: Buffer.alloc(32, 1),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  actor = {
    subjectId: staff.id,
    subjectType: 'ADMIN',
    sessionId: session.id,
    permissions: new Set(['pricing.read', 'pricing.metal_rates.manage']),
    roleCodes: ['SUPER_ADMIN'],
    rolePermissions: new Map([
      [
        'SUPER_ADMIN',
        new Set(role.permissions.map((entry) => entry.permission.code)),
      ],
    ]),
  };
  const tokens = module.get(TokenService);
  token = tokens.createAccessToken(actor);
  const readerRole = await prisma.role.findUniqueOrThrow({
    where: { code: 'ADMIN' },
  });
  // Only this approved role's controlled read grant should authorize the reader.
  await prisma.rolePermission.deleteMany({ where: { roleId: readerRole.id } });
  await prisma.rolePermission.create({
    data: {
      roleId: readerRole.id,
      permissionId: (
        await prisma.permission.findUniqueOrThrow({
          where: { code: 'pricing.read' },
        })
      ).id,
    },
  });
  const unsupportedRole = await prisma.role.create({
    data: {
      code: 'TEST_RATE_READER',
      name: 'Unsupported reader',
      isSystem: false,
      permissions: {
        create: { permission: { connect: { code: 'pricing.read' } } },
      },
    },
  });
  const unsupported = await prisma.adminUser.create({
    data: {
      email: 'unsupported-rate-reader@test.local',
      name: 'Unsupported',
      passwordHash: 'unused',
      roles: { create: { roleId: unsupportedRole.id } },
    },
  });
  const unsupportedSession = await prisma.authSession.create({
    data: {
      subjectType: 'ADMIN',
      adminUserId: unsupported.id,
      refreshTokenHash: Buffer.alloc(32, 3),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  unsupportedToken = tokens.createAccessToken({
    subjectId: unsupported.id,
    subjectType: 'ADMIN',
    sessionId: unsupportedSession.id,
  });
  const reader = await prisma.adminUser.create({
    data: {
      email: 'rate-reader@test.local',
      name: 'Reader',
      passwordHash: 'unused',
      roles: { create: { roleId: readerRole.id } },
    },
  });
  const readerSession = await prisma.authSession.create({
    data: {
      subjectType: 'ADMIN',
      adminUserId: reader.id,
      refreshTokenHash: Buffer.alloc(32, 2),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  readerToken = tokens.createAccessToken({
    subjectId: reader.id,
    subjectType: 'ADMIN',
    sessionId: readerSession.id,
  });
  catalogue = new CatalogueService(service, new AuditService(service));
  categoryId = (
    await catalogue.saveCategory(
      undefined,
      { name: 'Rate test rings', slug: 'rate-test-rings' },
      actor,
    )
  ).id;
});

afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  if (admin) {
    try {
      await admin.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    } finally {
      await admin.end();
    }
  }
});

describe('Admin metal rates on PostgreSQL 18', () => {
  it('reports every missing category explicitly', async () => {
    const current = await rates.current();
    expect(current.items).toHaveLength(5);
    expect(
      current.items.every(
        (item) =>
          item.status === 'CURRENT_METAL_RATE_UNAVAILABLE' &&
          item.rate === null,
      ),
    ).toBe(true);
  });
  it.each(['GOLD_9K', 'GOLD_18K', 'GOLD_22K', 'GOLD_24K'] as const)(
    'creates and independently selects purity category %s',
    async (metalCategory) => {
      const rate = await create({ metalCategory });
      expect(rate).toMatchObject({
        metalCategory,
        rateAmount: '7500.123456',
        basisWeight: '1.000000',
        basisUnit: 'GRAM',
        recordedByStaffId: actor.subjectId,
      });
      expect((await pricing.currentMetalRate(prisma, metalCategory))?.id).toBe(
        rate.id,
      );
    },
  );
  it('creates silver per kilogram without changing the basis', async () => {
    const rate = await create({
      metalCategory: 'SILVER',
      rateAmount: '95000.123456',
      basisUnit: 'KILOGRAM',
    });
    expect(await rates.get(rate.id)).toEqual(rate);
    expect(
      (await rates.current()).items.find(
        (item) => item.metalCategory === 'SILVER',
      )?.rate,
    ).toEqual(rate);
  });
  it('preserves exact database decimal precision', async () => {
    const rate = await create({
      effectiveAt: '2020-01-02T00:00:00Z',
      rateAmount: '9999999999999.999999',
      basisWeight: '999999999999.999999',
    });
    expect(await rates.get(rate.id)).toMatchObject({
      rateAmount: '9999999999999.999999',
      basisWeight: '999999999999.999999',
    });
  });
  it('preserves the effective instant and database clock with a non-UTC database default', async () => {
    const rate = await create({
      metalCategory: 'SILVER',
      effectiveAt: '2031-06-01T10:15:30.123+05:30',
    });
    expect(rate.effectiveAt).toBe('2031-06-01T04:45:30.123Z');
    const [stored] = await prisma.$queryRaw<
      { effectiveAt: string }[]
    >(Prisma.sql`
      SELECT to_char("effectiveAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "effectiveAt"
      FROM "MetalRate" WHERE "id" = ${rate.id}::uuid
    `);
    expect(stored!.effectiveAt).toBe(rate.effectiveAt);
    const current = await rates.current();
    expect(
      Math.abs(new Date(current.asOf).getTime() - Date.now()),
    ).toBeLessThan(1000);
    const [timezone] = await prisma.$queryRaw<
      { TimeZone: string }[]
    >`SHOW TIME ZONE`;
    expect(timezone!.TimeZone).toBe('Asia/Calcutta');
  });
  it('records the full creation audit in the same transaction', async () => {
    const rate = await create({
      effectiveAt: '2020-01-03T00:00:00Z',
      note: 'Reference METAL-123',
    });
    const audit = await prisma.authAuditEvent.findFirstOrThrow({
      where: { targetId: rate.id },
    });
    expect(audit).toMatchObject({
      eventType: 'pricing.metal_rate.created',
      actorSubjectType: 'ADMIN',
      actorAdminUserId: actor.subjectId,
      sessionId: actor.sessionId,
      targetType: 'MetalRate',
      ipAddress: '127.0.0.1',
      userAgent: context.userAgent,
      metadata: { after: rate },
    });
    expect(audit.createdAt).toBeInstanceOf(Date);
    expect(JSON.stringify(audit.metadata)).not.toMatch(
      /password|token|authorization/i,
    );
  });
  it('rolls back the rate when real audit persistence fails', async () => {
    const effectiveAt = '2020-01-04T00:00:00Z';
    const before = await prisma.authAuditEvent.count();
    await expect(
      rates.create(
        input({ effectiveAt }),
        { ...actor, sessionId: randomUUID() },
        context,
      ),
    ).rejects.toThrow();
    expect(await recordsAt(effectiveAt)).toHaveLength(0);
    expect(await prisma.authAuditEvent.count()).toBe(before);
  });
  it('returns 409 for a duplicate instant, including different offsets or basis units', async () => {
    await create({
      metalCategory: 'SILVER',
      effectiveAt: '2020-02-01T00:00:00Z',
    });
    await expect(
      create({
        metalCategory: 'SILVER',
        effectiveAt: '2020-02-01T05:30:00+05:30',
        basisUnit: 'KILOGRAM',
        rateAmount: '95000',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await recordsAt('2020-02-01T00:00:00Z', 'SILVER')).toHaveLength(1);
  });
  it('uses the database constraint for direct conflicting writes', async () => {
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
        return tx.metalRate.create({
          data: {
            metalCategory: 'SILVER',
            rateAmount: '10',
            basisWeight: '10',
            basisUnit: 'GRAM',
            effectiveAt: new Date('2020-02-01T00:00:00Z'),
          },
        });
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });
  it('allows exactly one concurrent creation and one atomic audit event', async () => {
    const effectiveAt = '2020-03-01T00:00:00Z';
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, i) =>
        create({ effectiveAt, rateAmount: `${7500 + i}` }),
      ),
    );
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    const rejected = results.filter((result) => result.status === 'rejected');
    expect(rejected).toHaveLength(5);
    for (const result of rejected)
      expect(result.reason).toMatchObject({ status: 409 });
    const stored = await recordsAt(effectiveAt);
    expect(stored).toHaveLength(1);
    expect(
      await prisma.authAuditEvent.count({ where: { targetId: stored[0]!.id } }),
    ).toBe(1);
  });
  it('preserves old records when inserting a backdated correction', async () => {
    const original = await create({
      metalCategory: 'GOLD_22K',
      effectiveAt: '2021-01-01T00:00:00Z',
      rateAmount: '6500',
    });
    const latest = await create({
      metalCategory: 'GOLD_22K',
      effectiveAt: '2022-01-01T00:00:00Z',
      rateAmount: '7000',
    });
    await create({
      metalCategory: 'GOLD_22K',
      effectiveAt: '2021-06-01T00:00:00Z',
      rateAmount: '6600',
    });
    expect(await rates.get(original.id)).toEqual(original);
    expect((await pricing.currentMetalRate(prisma, 'GOLD_22K'))?.id).toBe(
      latest.id,
    );
  });
  it('rejects historical UPDATE, DELETE and TRUNCATE at the database', async () => {
    const rate = await create({ effectiveAt: '2020-04-01T00:00:00Z' });
    await expect(
      prisma.metalRate.update({
        where: { id: rate.id },
        data: { rateAmount: '1' },
      }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.metalRate.delete({ where: { id: rate.id } }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`TRUNCATE TABLE "MetalRate"`,
    ).rejects.toThrow(/TRUNCATE is forbidden/);
    expect(await rates.get(rate.id)).toEqual(rate);
  });
  it('filters historical and future records with inclusive date ranges and stable pagination', async () => {
    const first = await create({
      metalCategory: 'SILVER',
      effectiveAt: '2030-01-01T00:00:00Z',
      basisUnit: 'KILOGRAM',
    });
    const second = await create({
      metalCategory: 'SILVER',
      effectiveAt: '2030-01-02T00:00:00Z',
      basisUnit: 'KILOGRAM',
    });
    const query = {
      page: 1,
      metalCategory: 'SILVER',
      basisUnit: 'KILOGRAM',
      effectiveAtFrom: first.effectiveAt,
      effectiveAtTo: second.effectiveAt,
      recordedAtFrom: first.recordedAt,
      recordedAtTo: second.recordedAt,
      limit: 1,
    } satisfies ListMetalRatesDto;
    expect(await rates.list(query)).toMatchObject({
      total: 2,
      page: 1,
      limit: 1,
      items: [second],
    });
    expect(await rates.list({ ...query, page: 2 })).toMatchObject({
      total: 2,
      page: 2,
      items: [first],
    });
    expect(await rates.list(query)).toEqual(await rates.list(query));
    expect((await rates.list({ ...query, page: 3 })).items).toHaveLength(0);
    expect((await rates.list({ ...query, basisUnit: 'GRAM' })).total).toBe(0);
  });
  it('uses a stable UUID tie-break for records with equal effective and recorded times', async () => {
    const effectiveAt = new Date('2040-01-01T00:00:00Z');
    const recordedAt = new Date('2026-01-01T00:00:00Z');
    const rows = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      const a = await tx.metalRate.create({
        data: {
          metalCategory: 'GOLD_9K',
          rateAmount: '100',
          basisWeight: '1',
          basisUnit: 'GRAM',
          effectiveAt,
          recordedAt,
        },
      });
      const b = await tx.metalRate.create({
        data: {
          metalCategory: 'GOLD_18K',
          rateAmount: '200',
          basisWeight: '1',
          basisUnit: 'GRAM',
          effectiveAt,
          recordedAt,
        },
      });
      expect(a.recordedAt).toEqual(b.recordedAt);
      return [a, b];
    });
    const query = {
      page: 1,
      effectiveAtFrom: effectiveAt.toISOString(),
      effectiveAtTo: effectiveAt.toISOString(),
      limit: 1,
    } satisfies ListMetalRatesDto;
    const actual = [
      (await rates.list(query)).items[0]!.id,
      (await rates.list({ ...query, page: 2 })).items[0]!.id,
    ];
    expect(actual).toEqual(
      rows
        .map((row) => row.id)
        .sort()
        .reverse(),
    );
  });
  it('returns 404 for missing rate details', async () => {
    await expect(rates.get(randomUUID())).rejects.toMatchObject({
      status: 404,
    });
  });
  it('selects an effective rate at the database millisecond boundary and excludes the next millisecond', async () => {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      const [clock] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT date_trunc('milliseconds', CURRENT_TIMESTAMP) AS now`;
      const atBoundary = await tx.metalRate.create({
        data: {
          metalCategory: 'GOLD_9K',
          rateAmount: '3000',
          basisWeight: '1',
          basisUnit: 'GRAM',
          effectiveAt: clock!.now,
        },
      });
      await tx.metalRate.create({
        data: {
          metalCategory: 'GOLD_9K',
          rateAmount: '3100',
          basisWeight: '1',
          basisUnit: 'GRAM',
          effectiveAt: new Date(clock!.now.getTime() + 1),
        },
      });
      expect((await pricing.currentMetalRate(tx, 'GOLD_9K'))?.id).toBe(
        atBoundary.id,
      );
    });
  });
  it('activates a scheduled rate naturally after its boundary and uses database transaction time', async () => {
    const previous = await pricing.currentMetalRate(prisma, 'GOLD_24K');
    const effectiveAt = new Date((await dbNow()).getTime() + 800);
    const scheduled = await create({
      metalCategory: 'GOLD_24K',
      effectiveAt: effectiveAt.toISOString(),
      rateAmount: '8000',
    });
    await prisma.$transaction(async (tx) => {
      expect((await pricing.currentMetalRate(tx, 'GOLD_24K'))?.id).toBe(
        previous!.id,
      );
      const current = await rates.current();
      expect(
        current.items.find((item) => item.metalCategory === 'GOLD_24K')?.rate
          ?.id,
      ).toBe(previous!.id);
      expect(
        (
          await rates.list(
            Object.assign(new ListMetalRatesDto(), {
              metalCategory: 'GOLD_24K',
            }),
          )
        ).items.some((rate) => rate.id === scheduled.id),
      ).toBe(true);
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.max(0, effectiveAt.getTime() - Date.now() + 30),
        ),
      );
      // The transaction clock stays fixed even after application time crosses activation.
      expect((await pricing.currentMetalRate(tx, 'GOLD_24K'))?.id).toBe(
        previous!.id,
      );
    });
    expect((await pricing.currentMetalRate(prisma, 'GOLD_24K'))?.id).toBe(
      scheduled.id,
    );
    expect(
      (await rates.current()).items.find(
        (item) => item.metalCategory === 'GOLD_24K',
      )?.rate?.id,
    ).toBe(scheduled.id);
  });
  it('runs HTTP creation, conflict, history, current and details through real RBAC and persistence', async () => {
    const payload = input({ effectiveAt: '2023-01-01T00:00:00Z' });
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', `Bearer ${unsupportedToken}`)
      .expect(403);
    await request(app.getHttpServer()).post(base).send(payload).expect(401);
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', `Bearer ${readerToken}`)
      .send(payload)
      .expect(403);
    const created = await request(app.getHttpServer())
      .post(base)
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(201);
    const body = created.body as { id: string; recordedByStaffId: string };
    expect(body.recordedByStaffId).toBe(actor.subjectId);
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', `Bearer ${token}`)
      .send(payload)
      .expect(409);
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', `Bearer ${readerToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`${base}/current`)
      .set('Authorization', `Bearer ${readerToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`${base}/${body.id}`)
      .set('Authorization', `Bearer ${readerToken}`)
      .expect(200);
    await request(app.getHttpServer())
      .get(`${base}/${randomUUID()}`)
      .set('Authorization', `Bearer ${readerToken}`)
      .expect(404);
    expect(
      await prisma.authAuditEvent.count({ where: { targetId: body.id } }),
    ).toBe(1);
  });

  async function product(
    metalCategory: MetalCategory,
    weight: string,
    unit: WeightUnit,
    fixed = false,
  ) {
    const created = await catalogue.createProduct(
      {
        categoryId,
        name: 'Rate regression ring',
        slug: `rate-ring-${randomUUID()}`,
        description: 'Integration fixture',
        metalCategory,
        fulfilmentType: 'READY_TO_SHIP',
        status: 'ACTIVE',
        initialVariant: {
          sku: randomUUID(),
          netMetalWeight: weight,
          weightUnit: unit,
          pricing: fixed
            ? { pricingMode: 'FIXED', fixedSellingPrice: '1234.5678' }
            : { pricingMode: 'DYNAMIC' },
        },
        makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '10' },
      },
      actor,
    );
    return created.variants[0]!;
  }

  it.each([
    ['GRAM', '1', '2010.00'],
    ['KILOGRAM', '0.001', '2010.00'],
    ['MILLIGRAM', '1000', '2010.00'],
    ['CARAT', '5', '2010.00'],
    ['TROY_OUNCE', '1', '74.30'],
  ] as const)(
    'keeps existing gold and silver normalization for %s',
    async (basisUnit, basisWeight, expectedPrice) => {
      const effectiveAt = (await dbNow()).toISOString();
      for (const metalCategory of ['GOLD_18K', 'SILVER'] as const) {
        const rate = await create({
          metalCategory,
          basisUnit,
          basisWeight,
          effectiveAt,
          rateAmount: '1000',
        });
        const variant = await product(metalCategory, '2', 'GRAM');
        expect(await pricing.calculateVariantPrice(variant.id)).toMatchObject({
          status: 'AVAILABLE',
          unitPrice: expectedPrice,
          breakdown: {
            metalRateId: rate.id,
            metalRateBasisUnit: basisUnit,
            makingCharge: '10.00',
          },
        });
      }
    },
  );
  it('normalizes silver per kilogram against a variant measured in grams', async () => {
    const rate = await create({
      metalCategory: 'SILVER',
      rateAmount: '95000',
      basisWeight: '1',
      basisUnit: 'KILOGRAM',
      effectiveAt: (await dbNow()).toISOString(),
    });
    const variant = await product('SILVER', '2.5', 'GRAM');
    expect(await pricing.calculateVariantPrice(variant.id)).toMatchObject({
      unitPrice: '247.50',
      breakdown: { metalRateId: rate.id, metalValue: '237.50' },
    });
  });
  it('preserves fixed prices when metal rates change', async () => {
    const variant = await product('SILVER', '1', 'GRAM', true);
    const before = await pricing.calculateVariantPrice(variant.id);
    await create({
      metalCategory: 'SILVER',
      effectiveAt: (await dbNow()).toISOString(),
      rateAmount: '110',
    });
    expect(await pricing.calculateVariantPrice(variant.id)).toEqual(before);
    expect(before).toMatchObject({
      unitPrice: '1234.57',
      breakdown: { metalRateId: null },
    });
  });
  it('keeps future rates out of current product prices and uses rates effective now', async () => {
    const current = await create({
      metalCategory: 'GOLD_22K',
      effectiveAt: (await dbNow()).toISOString(),
      rateAmount: '7000',
    });
    const variant = await product('GOLD_22K', '2', 'GRAM');
    const before = await pricing.calculateVariantPrice(variant.id);
    const future = await create({
      metalCategory: 'GOLD_22K',
      effectiveAt: '2035-01-01T00:00:00Z',
      rateAmount: '9000',
    });
    expect(await pricing.calculateVariantPrice(variant.id)).toEqual(before);
    expect(before).toMatchObject({
      unitPrice: '14010.00',
      breakdown: { metalRateId: current.id },
    });
    const replacement = await create({
      metalCategory: 'GOLD_22K',
      effectiveAt: (await dbNow()).toISOString(),
      rateAmount: '7100',
    });
    expect(await pricing.calculateVariantPrice(variant.id)).toMatchObject({
      unitPrice: '14210.00',
      breakdown: { metalRateId: replacement.id },
    });
    expect(await rates.get(current.id)).toEqual(current);
    expect(await rates.get(future.id)).toEqual(future);
  });
  it('keeps checkout acknowledgement, authoritative pricing, snapshots and inventory behavior intact', async () => {
    const service = prisma as unknown as PrismaService;
    const config = new ConfigService(configuration) as ConfigService<
      EnvironmentVariables,
      true
    >;
    const inventory = new InventoryService(service);
    const carts = new CartService(
      service,
      pricing,
      new CartTokenService(),
      config,
    );
    const checkout = new CheckoutService(
      service,
      carts,
      pricing,
      inventory,
      new CheckoutPriceAcknowledgementService(config),
      config,
    );
    await create({
      metalCategory: 'GOLD_18K',
      effectiveAt: (await dbNow()).toISOString(),
      rateAmount: '6000',
    });
    const variant = await product('GOLD_18K', '2', 'GRAM');
    await inventory.stockIn(variant.id, 3);
    const cart = await carts.createGuestCart();
    await carts.addItem(cart.guestToken, variant.id, 1);
    const pickup = {
      fulfilmentMethod: 'SHOWROOM_PICKUP' as const,
      contact: { recipientName: 'Rate Tester', phone: '+919876543210' },
    };
    const preview = await checkout.preview(cart.guestToken, pickup);
    expect(preview.total).toBe('12010.00');
    await create({
      metalCategory: 'GOLD_18K',
      effectiveAt: '2036-01-01T00:00:00Z',
      rateAmount: '9999',
    });
    const active = await create({
      metalCategory: 'GOLD_18K',
      effectiveAt: (await dbNow()).toISOString(),
      rateAmount: '6100',
    });
    const changed = await checkout.confirm(cart.guestToken, randomUUID(), {
      ...pickup,
      priceAcknowledgementToken: preview.priceAcknowledgement.token,
    });
    expect(changed).toMatchObject({
      code: 'PRICE_CHANGED',
      latestPricing: { total: '12210.00' },
    });
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.inventoryReservation.count()).toBe(0);
    const refreshed = await checkout.preview(cart.guestToken, pickup);
    const confirmed = await checkout.confirm(cart.guestToken, randomUUID(), {
      ...pickup,
      priceAcknowledgementToken: refreshed.priceAcknowledgement.token,
    });
    if ('code' in confirmed)
      throw new Error('Fresh acknowledgement must permit confirmation');
    expect(confirmed.total).toBe('12210.00');
    const snapshot = await prisma.orderItem.findFirstOrThrow({
      where: { order: { publicId: confirmed.orderId } },
    });
    expect(snapshot.pricingBreakdown).toMatchObject({ metalRateId: active.id });
    await create({
      metalCategory: 'GOLD_18K',
      effectiveAt: (await dbNow()).toISOString(),
      rateAmount: '6200',
    });
    expect(
      await prisma.orderItem.findUnique({ where: { id: snapshot.id } }),
    ).toEqual(snapshot);
    expect(
      await prisma.inventory.findUnique({ where: { variantId: variant.id } }),
    ).toMatchObject({ quantityOnHand: 3, quantityReserved: 1 });
  });
});
