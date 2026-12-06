import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import request from 'supertest';
import {
  PrismaClient,
  type MetalCategory,
} from '../src/generated/prisma/client.js';
import { EnvironmentVariables } from '../src/config/environment.validation.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { AdminPricingModule } from '../src/features/admin-pricing/admin-pricing.module.js';
import { AdminPricingService } from '../src/features/admin-pricing/admin-pricing.service.js';
import { ListPricingItemsDto } from '../src/features/admin-pricing/admin-pricing.dto.js';
import { AuditService } from '../src/features/auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../src/features/auth/auth.types.js';
import { ROLE_PERMISSION_MAP } from '../src/features/auth/rbac.constants.js';
import { syncRbacDefinitions } from '../src/features/auth/rbac-seed.js';
import {
  historicalRoles,
  HISTORICAL_ROLES,
} from './helpers/historical-roles.js';
import { TokenService } from '../src/features/auth/token.service.js';
import { CatalogueService } from '../src/features/catalogue/catalogue.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CheckoutService } from '../src/features/checkout/checkout.service.js';
import { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';

const databaseName = `phase4c_${randomUUID().replaceAll('-', '')}`;
const configuration = {
  JWT_ACCESS_SECRET: 'pricing-tests-secret-at-least-32-characters',
  JWT_ISSUER: 'pricing-tests',
  JWT_AUDIENCE: 'pricing-tests',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  OTP_DELIVERY_ADAPTER: 'development',
  PASSWORD_RESET_DELIVERY_ADAPTER: 'development',
  CART_TTL_DAYS: 30,
  CART_MAX_ITEM_QUANTITY: 10,
  CHECKOUT_RESERVATION_TTL_MINUTES: 15,
  CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: 15,
};
const context = {
  ipAddress: '127.0.0.1',
  userAgent: 'admin-pricing-integration',
  deviceInfo: null,
};
let admin: Client;
let prisma: PrismaClient;
let app: INestApplication;
let pricing: PricingService;
let service: AdminPricingService;
let catalogue: CatalogueService;
let actor: AuthenticatedPrincipal;
let categoryId: string;
const tokens: Record<string, string> = {};
let tokenService: TokenService;
const base = (productId: string, variantId: string) =>
  `/api/v1/admin/pricing/products/${productId}/variants/${variantId}`;
const page = () => new ListPricingItemsDto();

async function staff(
  roleCodes: string[],
  email = `${randomUUID()}@pricing.test`,
) {
  const roles = await prisma.role.findMany({
    where: { code: { in: roleCodes } },
    include: { permissions: { include: { permission: true } } },
  });
  const user = await prisma.adminUser.create({
    data: {
      email,
      name: 'Pricing tester',
      passwordHash: 'unused',
      roles: { create: roles.map((r) => ({ roleId: r.id })) },
    },
  });
  const session = await prisma.authSession.create({
    data: {
      subjectType: 'ADMIN',
      adminUserId: user.id,
      refreshTokenHash: randomBytes(32),
      tokenFamilyId: randomUUID(),
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  const principal: AuthenticatedPrincipal = {
    subjectType: 'ADMIN',
    subjectId: user.id,
    sessionId: session.id,
    roleCodes,
    rolePermissions: new Map(
      roles.map((role) => [
        role.code,
        new Set(role.permissions.map((entry) => entry.permission.code)),
      ]),
    ),
    permissions: new Set(
      roleCodes.flatMap(
        (r) => ROLE_PERMISSION_MAP[r as keyof typeof ROLE_PERMISSION_MAP] ?? [],
      ),
    ),
  };
  return { principal, token: tokenService.createAccessToken(principal) };
}
async function product(metalCategory: MetalCategory = 'SILVER') {
  const p = await catalogue.createProduct(
    {
      categoryId,
      name: 'Pricing ring',
      jewelleryGroupIds: ['00000000-0000-4000-8000-000000000003'],
      slug: `pricing-${randomUUID()}`,
      description: 'Integration fixture',
      metalCategory,
      fulfilmentType: 'READY_TO_SHIP',
      status: 'ACTIVE',
      initialVariant: {
        sku: randomUUID(),
        netMetalWeight: '2.5',
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000' },
      },
      makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '10' },
    },
    actor,
  );
  return { productId: p.id, variantId: p.variants[0]!.id };
}
async function state() {
  return {
    orders: await prisma.order.count(),
    reservations: await prisma.inventoryReservation.count(),
    inventories: await prisma.inventory.findMany({ orderBy: { id: 'asc' } }),
    movements: await prisma.inventoryMovement.count(),
    carts: await prisma.cart.count(),
    acknowledgements: await prisma.checkoutPriceAcknowledgement.count(),
  };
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
  )
    throw new Error('Only loopback PostgreSQL databases permitted');
  admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const version = await admin.query<{ version: number }>(
    "SELECT current_setting('server_version_num')::int / 10000 AS version",
  );
  if (version.rows[0]!.version !== 18)
    throw new Error('PostgreSQL 18 required');
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  url.pathname = `/${databaseName}`;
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
  const db = prisma as unknown as PrismaService;
  const module = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({
        isGlobal: true,
        ignoreEnvFile: true,
        ignoreEnvVars: true,
        load: [() => configuration],
      }),
      AdminPricingModule,
    ],
  })
    .overrideProvider(PrismaService)
    .useValue(db)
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
  pricing = module.get(PricingService);
  service = module.get(AdminPricingService);
  tokenService = module.get(TokenService);
  await syncRbacDefinitions(prisma);
  await historicalRoles(prisma);
  for (const code of [
    ...Object.keys(ROLE_PERMISSION_MAP),
    ...HISTORICAL_ROLES,
  ]) {
    const result = await staff([code]);
    tokens[code] = result.token;
    if (code === 'ADMIN') actor = result.principal;
  }
  tokens['NONE'] = (await staff([])).token;
  tokens['MULTIPLE'] = (
    await staff([
      'CATALOGUE_MANAGER',
      'INVENTORY_MANAGER',
      'ORDER_MANAGER',
      'CUSTOMER_SUPPORT',
    ])
  ).token;
  catalogue = new CatalogueService(db, new AuditService(db));
  categoryId = (
    await catalogue.saveCategory(
      undefined,
      { name: 'Pricing rings', slug: 'pricing-rings' },
      actor,
    )
  ).id;
  await prisma.metalRate.create({
    data: {
      metalCategory: 'SILVER',
      rateAmount: '95000',
      basisWeight: '1',
      basisUnit: 'KILOGRAM',
      effectiveAt: new Date('2020-01-01T00:00:00Z'),
    },
  });
});
afterAll(async () => {
  await app?.close();
  await prisma?.$disconnect();
  if (admin) {
    await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
});

describe('Admin pricing PostgreSQL 18', () => {
  it.each(['SUPER_ADMIN', 'ADMIN'])(
    '%s reads and modifies pricing through a real database session',
    async (role) => {
      const p = await product();
      const route = base(p.productId, p.variantId);
      await request(app.getHttpServer())
        .get(route)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .expect(200);
      await request(app.getHttpServer())
        .put(route)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .send({ pricingMode: 'FIXED', fixedSellingPrice: '1234.5678' })
        .expect(200);
      expect(
        (
          await prisma.variantPricing.findUniqueOrThrow({
            where: { variantId: p.variantId },
          })
        ).fixedSellingPrice?.toFixed(4),
      ).toBe('1234.5678');
    },
  );
  it.each([
    'CATALOGUE_MANAGER',
    'INVENTORY_MANAGER',
    'ORDER_MANAGER',
    'CUSTOMER_SUPPORT',
    'NONE',
    'MULTIPLE',
  ])(
    '%s is denied read, preview and mutation with real sessions',
    async (role) => {
      const p = await product();
      const route = base(p.productId, p.variantId);
      for (const suffix of [
        '',
        '/preview',
        '/components',
        '/making-charges',
        '/stones',
      ])
        await request(app.getHttpServer())
          .get(route + suffix)
          .set('Authorization', `Bearer ${tokens[role]}`)
          .expect(403);
      await request(app.getHttpServer())
        .put(route)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .send({ pricingMode: 'FIXED', fixedSellingPrice: '1' })
        .expect(403);
    },
  );
  it('rejects unauthenticated, revoked and expired sessions', async () => {
    const p = await product();
    const route = base(p.productId, p.variantId);
    await request(app.getHttpServer()).get(route).expect(401);
    await request(app.getHttpServer())
      .put(route)
      .send({ pricingMode: 'DYNAMIC' })
      .expect(401);
    for (const expired of [false, true]) {
      const user = await staff(['ADMIN']);
      await prisma.authSession.update({
        where: { id: user.principal.sessionId },
        data: expired
          ? {
              createdAt: new Date(Date.now() - 7200000),
              expiresAt: new Date(Date.now() - 3600000),
            }
          : { revokedAt: new Date() },
      });
      await request(app.getHttpServer())
        .get(route)
        .set('Authorization', `Bearer ${user.token}`)
        .expect(401);
    }
  });
  it('requires the authorized role even when unrelated roles jointly supply pricing permissions', async () => {
    const p = await product();
    const permission = await prisma.permission.findMany({
      where: { code: { in: ['pricing.read', 'pricing.update'] } },
    });
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'CATALOGUE_MANAGER' },
    });
    try {
      await prisma.rolePermission.createMany({
        data: permission.map((item) => ({
          roleId: role.id,
          permissionId: item.id,
        })),
      });
      for (const key of ['CATALOGUE_MANAGER', 'MULTIPLE']) {
        await request(app.getHttpServer())
          .get(base(p.productId, p.variantId))
          .set('Authorization', `Bearer ${tokens[key]}`)
          .expect(403);
        await request(app.getHttpServer())
          .put(base(p.productId, p.variantId))
          .set('Authorization', `Bearer ${tokens[key]}`)
          .send({ pricingMode: 'DYNAMIC' })
          .expect(403);
      }
    } finally {
      await prisma.rolePermission.deleteMany({
        where: {
          roleId: role.id,
          permissionId: { in: permission.map((item) => item.id) },
        },
      });
    }
  });
  it('checks live pricing permission revocation independently of the role', async () => {
    const p = await product();
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'pricing.update' },
    });
    try {
      await prisma.rolePermission.delete({
        where: {
          roleId_permissionId: { roleId: role.id, permissionId: permission.id },
        },
      });
      await request(app.getHttpServer())
        .put(base(p.productId, p.variantId))
        .set('Authorization', `Bearer ${tokens['ADMIN']}`)
        .send({ pricingMode: 'DYNAMIC' })
        .expect(403);
      await request(app.getHttpServer())
        .get(base(p.productId, p.variantId))
        .set('Authorization', `Bearer ${tokens['ADMIN']}`)
        .expect(200);
    } finally {
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
  });
  it('cannot borrow a pricing permission from an unrelated role when an authorized role lacks it', async () => {
    const p = await product();
    const user = await staff(['ADMIN', 'CATALOGUE_MANAGER']);
    const adminRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const otherRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'CATALOGUE_MANAGER' },
    });
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'pricing.update' },
    });
    try {
      await prisma.rolePermission.delete({
        where: {
          roleId_permissionId: {
            roleId: adminRole.id,
            permissionId: permission.id,
          },
        },
      });
      await prisma.rolePermission.create({
        data: { roleId: otherRole.id, permissionId: permission.id },
      });
      await request(app.getHttpServer())
        .get(base(p.productId, p.variantId))
        .set('Authorization', `Bearer ${user.token}`)
        .expect(200);
      await request(app.getHttpServer())
        .put(base(p.productId, p.variantId))
        .set('Authorization', `Bearer ${user.token}`)
        .send({ pricingMode: 'DYNAMIC' })
        .expect(403);
      expect(
        (await service.get(p.productId, p.variantId)).pricing!.pricingMode,
      ).toBe('FIXED');
    } finally {
      await prisma.rolePermission.deleteMany({
        where: { roleId: otherRole.id, permissionId: permission.id },
      });
      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: adminRole.id,
            permissionId: permission.id,
          },
        },
        create: { roleId: adminRole.id, permissionId: permission.id },
        update: {},
      });
    }
  });
  it('preserves all role assignments and non-pricing permission definitions', async () => {
    const supported = await prisma.role.findMany({
      where: { code: { in: Object.keys(ROLE_PERMISSION_MAP) } },
      select: { code: true },
    });
    expect(supported.map(({ code }) => code).sort()).toEqual(
      Object.keys(ROLE_PERMISSION_MAP).sort(),
    );
    const historical = [
      'CATALOGUE_MANAGER',
      'INVENTORY_MANAGER',
      'ORDER_MANAGER',
      'CUSTOMER_SUPPORT',
    ];
    expect(
      (
        await prisma.role.findMany({
          where: { code: { in: historical } },
          select: { code: true },
        })
      )
        .map(({ code }) => code)
        .sort(),
    ).toEqual(historical.sort());
    for (const [code, expected] of Object.entries(ROLE_PERMISSION_MAP)) {
      const actual = await prisma.role.findUniqueOrThrow({
        where: { code },
        include: { permissions: { include: { permission: true } } },
      });
      expect(
        actual.permissions.map((item) => item.permission.code).sort(),
      ).toEqual([...expected].sort());
    }
  });
  it('creates and updates a complete pricing row without changing its identity', async () => {
    const p = await product();
    const before = await prisma.variantPricing.findUniqueOrThrow({
      where: { variantId: p.variantId },
    });
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'DYNAMIC' },
      actor,
      context,
    );
    expect(
      await prisma.variantPricing.findUnique({ where: { id: before.id } }),
    ).toMatchObject({ pricingMode: 'DYNAMIC', fixedSellingPrice: null });
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'FIXED', fixedSellingPrice: '4321.1234' },
      actor,
      context,
    );
    expect(
      await prisma.variantPricing.count({ where: { variantId: p.variantId } }),
    ).toBe(1);
    expect(await pricing.calculateVariantPrice(p.variantId)).toMatchObject({
      unitPrice: '4321.12',
    });
    const count = await prisma.variantPricing.count();
    // The domain requires pricing at variant creation, so exercise creation in a single transaction.
    await prisma.$transaction(async (tx) => {
      const variant = await tx.productVariant.create({
        data: {
          productId: p.productId,
          sku: randomUUID(),
          netMetalWeight: '1',
          weightUnit: 'GRAM',
        },
      });
      await tx.variantPricing.create({
        data: {
          variantId: variant.id,
          pricingMode: 'FIXED',
          fixedSellingPrice: '99.1234',
        },
      });
    });
    expect(await prisma.variantPricing.count()).toBe(count + 1);
  });
  it.each([
    ['FIXED_PER_PIECE', '12.123456', '249.62', '12.12'],
    ['PER_GRAM', '12.123456', '267.81', '30.31'],
    ['PERCENTAGE_OF_METAL_VALUE', '10', '261.25', '23.75'],
  ] as const)(
    'uses the authoritative engine for %s',
    async (method, chargeValue, unitPrice, makingCharge) => {
      const p = await product();
      await service.configure(
        p.productId,
        p.variantId,
        {
          pricingMode: 'DYNAMIC',
          makingChargeRule: { method, chargeValue },
          expectedMakingChargeVersion: (
            await service.get(p.productId, p.variantId)
          ).makingChargeVersion,
        },
        actor,
      );
      expect(await service.preview(p.productId, p.variantId)).toMatchObject({
        status: 'AVAILABLE',
        unitPrice,
        breakdown: {
          metalValue: '237.50',
          makingCharge,
          metalRateBasisUnit: 'KILOGRAM',
        },
      });
      expect(await pricing.calculateVariantPrice(p.variantId)).toMatchObject({
        unitPrice,
      });
    },
  );
  it('applies making changes to all sibling dynamic variants without creating another rule', async () => {
    const p = await product();
    const sibling = await catalogue.saveVariant(
      p.productId,
      undefined,
      {
        sku: randomUUID(),
        netMetalWeight: '1',
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'DYNAMIC' },
      },
      actor,
    );
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'DYNAMIC' },
      actor,
    );
    await service.saveMakingCharges(
      p.productId,
      p.variantId,
      {
        method: 'FIXED_PER_PIECE',
        chargeValue: '50',
        expectedMakingChargeVersion: (
          await service.get(p.productId, p.variantId)
        ).makingChargeVersion,
      },
      actor,
    );
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '287.50',
    });
    expect(await pricing.calculateVariantPrice(sibling.id)).toMatchObject({
      unitPrice: '145.00',
    });
    expect(
      await prisma.productMakingChargeRule.count({
        where: { productId: p.productId },
      }),
    ).toBe(1);
  });
  it('retrieves and updates the product-wide making rule through HTTP with an audit event', async () => {
    const p = await product();
    const route = `${base(p.productId, p.variantId)}/making-charges`;
    const saved = await request(app.getHttpServer())
      .put(route)
      .set('Authorization', `Bearer ${tokens['SUPER_ADMIN']}`)
      .send({
        method: 'PER_GRAM',
        chargeValue: '12.123456',
        currencyCode: 'INR',
        expectedMakingChargeVersion: (
          await service.get(p.productId, p.variantId)
        ).makingChargeVersion,
      })
      .expect(200);
    const read = await request(app.getHttpServer())
      .get(route)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(200);
    expect(read.body).toEqual(saved.body);
    expect(
      await prisma.authAuditEvent.count({
        where: {
          eventType: 'pricing.making_charge.updated',
          targetId: (saved.body as { id: string }).id,
        },
      }),
    ).toBe(1);
  });
  it('manages all supported components, detects duplicates, and prices them only in DYNAMIC mode', async () => {
    const p = await product();
    const route = base(p.productId, p.variantId);
    const ids: string[] = [];
    for (const componentType of ['STONE', 'LABOUR', 'OTHER']) {
      const created = await request(app.getHttpServer())
        .post(`${route}/components`)
        .set('Authorization', `Bearer ${tokens['ADMIN']}`)
        .send({ componentType, name: componentType, amount: '10.1234' })
        .expect(201);
      ids.push((created.body as { id: string }).id);
    }
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '1000.00',
      breakdown: { components: [] },
    });
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'DYNAMIC' },
      actor,
    );
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '277.87',
      breakdown: {
        components: expect.arrayContaining([
          expect.objectContaining({ type: 'STONE', amount: '10.12' }),
          expect.objectContaining({ type: 'LABOUR', amount: '10.12' }),
          expect.objectContaining({ type: 'OTHER', amount: '10.12' }),
        ]),
      },
    });
    await request(app.getHttpServer())
      .patch(`${route}/components/${ids[0]!}`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ amount: '20.9999' })
      .expect(200);
    expect(
      (
        await prisma.variantPriceComponent.findUniqueOrThrow({
          where: { id: ids[0]! },
        })
      ).amount.toFixed(4),
    ).toBe('20.9999');
    await request(app.getHttpServer())
      .post(`${route}/components`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ componentType: 'STONE', name: 'stone', amount: '1' })
      .expect(409);
    const listing = await request(app.getHttpServer())
      .get(`${route}/components?page=1&limit=2`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(200);
    expect(listing.body).toMatchObject({ total: 3, page: 1, limit: 2 });
    expect((listing.body as { items: unknown[] }).items).toHaveLength(2);
    await request(app.getHttpServer())
      .delete(`${route}/components/${ids[0]!}`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(200);
    expect(
      (await service.components(p.productId, p.variantId, page())).total,
    ).toBe(2);
  });
  it('manages stone/diamond metadata without changing net metal weight or selling price', async () => {
    const p = await product();
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'DYNAMIC' },
      actor,
    );
    const before = await service.preview(p.productId, p.variantId);
    const route = base(p.productId, p.variantId);
    const diamond = {
      cut: 'Round',
      colour: 'D',
      clarity: 'VS1',
      certificationAuthority: 'Existing lab',
      certificateNumber: randomUUID(),
    };
    const created = await request(app.getHttpServer())
      .post(`${route}/stones`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({
        stoneType: 'Natural diamond',
        quantity: 2,
        totalStoneWeight: '0.123456',
        weightUnit: 'CARAT',
        diamond,
      })
      .expect(201);
    const id = (created.body as { id: string }).id;
    expect(await service.preview(p.productId, p.variantId)).toEqual(before);
    await request(app.getHttpServer())
      .patch(`${route}/stones/${id}`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({
        quantity: 3,
        totalStoneWeight: '1.234567',
        diamond: { ...diamond, clarity: 'VVS1' },
      })
      .expect(200);
    const listed = await request(app.getHttpServer())
      .get(`${route}/stones`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(200);
    expect(listed.body).toMatchObject({
      total: 1,
      items: [
        {
          id,
          quantity: 3,
          totalStoneWeight: '1.234567',
          diamond: { clarity: 'VVS1' },
        },
      ],
    });
    expect(await service.preview(p.productId, p.variantId)).toEqual(before);
    await service.saveComponent(
      p.productId,
      p.variantId,
      undefined,
      { componentType: 'STONE', name: 'Diamond charge', amount: '100' },
      actor,
    );
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '347.50',
      netMetalWeight: '2.500000',
    });
    await request(app.getHttpServer())
      .patch(`${route}/stones/${id}`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ totalStoneWeight: null, weightUnit: null, diamond: null })
      .expect(200);
    expect(
      await prisma.diamondSpecification.count({
        where: { variantStoneId: id },
      }),
    ).toBe(0);
    await request(app.getHttpServer())
      .delete(`${route}/stones/${id}`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(200);
    expect((await service.stones(p.productId, p.variantId, page())).total).toBe(
      0,
    );
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '347.50',
    });
  });
  it('rolls back stone creation on duplicate diamond certificate', async () => {
    const p = await product();
    const input = {
      stoneType: 'Diamond',
      quantity: 1,
      diamond: {
        cut: 'Round',
        colour: 'D',
        clarity: 'VS1',
        certificationAuthority: 'Lab',
        certificateNumber: randomUUID(),
      },
    };
    await service.saveStone(p.productId, p.variantId, undefined, input, actor);
    const before = await prisma.authAuditEvent.count();
    await expect(
      service.saveStone(p.productId, p.variantId, undefined, input, actor),
    ).rejects.toMatchObject({ status: 409 });
    expect((await service.stones(p.productId, p.variantId, page())).total).toBe(
      1,
    );
    expect(await prisma.authAuditEvent.count()).toBe(before);
  });
  it('rejects invalid configuration fields, values and ownership through HTTP', async () => {
    const p = await product();
    const route = base(p.productId, p.variantId);
    for (const fixedSellingPrice of ['0', '-1', 'NaN', '1e4', '1.00001', 1])
      await request(app.getHttpServer())
        .put(route)
        .set('Authorization', `Bearer ${tokens['ADMIN']}`)
        .send({ pricingMode: 'FIXED', fixedSellingPrice })
        .expect(400);
    await request(app.getHttpServer())
      .put(route)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ pricingMode: 'INSPECTION_REQUIRED' })
      .expect(400);
    await request(app.getHttpServer())
      .put(`${route}/making-charges`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ method: 'PERCENTAGE_OF_METAL_VALUE', chargeValue: '100.000001' })
      .expect(400);
    await request(app.getHttpServer())
      .post(`${route}/stones`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ stoneType: 'Ruby', quantity: 1, totalStoneWeight: '1' })
      .expect(400);
    await request(app.getHttpServer())
      .get(base(randomUUID(), p.variantId))
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(404);
    await request(app.getHttpServer())
      .put(base(randomUUID(), p.variantId))
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .send({ pricingMode: 'DYNAMIC' })
      .expect(404);
    const other = await product();
    const component = await service.saveComponent(
      other.productId,
      other.variantId,
      undefined,
      { componentType: 'OTHER', name: 'Other', amount: '1' },
      actor,
    );
    const stone = await service.saveStone(
      other.productId,
      other.variantId,
      undefined,
      { stoneType: 'Ruby', quantity: 1 },
      actor,
    );
    for (const path of [`/components/${component.id}`, `/stones/${stone.id}`]) {
      await request(app.getHttpServer())
        .patch(route + path)
        .set('Authorization', `Bearer ${tokens['ADMIN']}`)
        .send({})
        .expect(404);
      await request(app.getHttpServer())
        .delete(route + path)
        .set('Authorization', `Bearer ${tokens['ADMIN']}`)
        .expect(404);
    }
  });
  it('previews inspection-required pricing read-only without an artificial fixed price', async () => {
    const p = await product('GOLD_9K');
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'DYNAMIC' },
      actor,
    );
    const before = await state();
    const auditCount = await prisma.authAuditEvent.count();
    const row = await prisma.variantPricing.findUnique({
      where: { variantId: p.variantId },
    });
    const preview = await request(app.getHttpServer())
      .get(`${base(p.productId, p.variantId)}/preview`)
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .expect(200);
    expect(preview.body).toMatchObject({
      pricingMode: 'DYNAMIC',
      status: 'INSPECTION_REQUIRED',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    });
    expect(await state()).toEqual(before);
    expect(await prisma.authAuditEvent.count()).toBe(auditCount);
    expect(
      await prisma.variantPricing.findUnique({
        where: { variantId: p.variantId },
      }),
    ).toEqual(row);
  });
  it('rolls back an atomic configuration, making charge and component replacement when auditing fails', async () => {
    const p = await product();
    await service.saveComponent(
      p.productId,
      p.variantId,
      undefined,
      { componentType: 'OTHER', name: 'Retained', amount: '10.1234' },
      actor,
    );
    const before = await service.get(p.productId, p.variantId);
    const components = await service.components(
      p.productId,
      p.variantId,
      page(),
    );
    await expect(
      service.configure(
        p.productId,
        p.variantId,
        {
          pricingMode: 'DYNAMIC',
          makingChargeRule: { method: 'PER_GRAM', chargeValue: '20' },
          expectedMakingChargeVersion: before.makingChargeVersion,
          components: [{ componentType: 'STONE', name: 'New', amount: '5' }],
        },
        { ...actor, sessionId: randomUUID() },
      ),
    ).rejects.toThrow();
    expect(await service.get(p.productId, p.variantId)).toEqual(before);
    expect(await service.components(p.productId, p.variantId, page())).toEqual(
      components,
    );
  });
  it('rolls back every mutation family when audit persistence fails', async () => {
    const p = await product();
    const component = await service.saveComponent(
      p.productId,
      p.variantId,
      undefined,
      { componentType: 'STONE', name: 'Stone', amount: '1' },
      actor,
    );
    const stone = await service.saveStone(
      p.productId,
      p.variantId,
      undefined,
      { stoneType: 'Ruby', quantity: 1 },
      actor,
    );
    const bad = { ...actor, sessionId: randomUUID() };
    const before = {
      config: await service.get(p.productId, p.variantId),
      components: await service.components(p.productId, p.variantId, page()),
      stones: await service.stones(p.productId, p.variantId, page()),
      auditCount: await prisma.authAuditEvent.count(),
    };
    const mutations = [
      () =>
        service.saveMakingCharges(
          p.productId,
          p.variantId,
          {
            method: 'PER_GRAM',
            chargeValue: '100',
            expectedMakingChargeVersion: before.config.makingChargeVersion,
          },
          bad,
        ),
      () =>
        service.saveComponent(
          p.productId,
          p.variantId,
          undefined,
          { componentType: 'OTHER', name: 'New', amount: '2' },
          bad,
        ),
      () =>
        service.saveComponent(
          p.productId,
          p.variantId,
          component.id,
          { amount: '2' },
          bad,
        ),
      () =>
        service.removeComponent(p.productId, p.variantId, component.id, bad),
      () =>
        service.saveStone(
          p.productId,
          p.variantId,
          undefined,
          { stoneType: 'Ruby', quantity: 1 },
          bad,
        ),
      () =>
        service.saveStone(
          p.productId,
          p.variantId,
          stone.id,
          { quantity: 2 },
          bad,
        ),
      () => service.removeStone(p.productId, p.variantId, stone.id, bad),
    ];
    for (const mutate of mutations) await expect(mutate()).rejects.toThrow();
    expect({
      config: await service.get(p.productId, p.variantId),
      components: await service.components(p.productId, p.variantId, page()),
      stones: await service.stones(p.productId, p.variantId, page()),
      auditCount: await prisma.authAuditEvent.count(),
    }).toEqual(before);
  });
  it('serializes concurrent atomic updates and records their actual preceding state', async () => {
    const p = await product();
    await Promise.all(
      ['111.1111', '222.2222', '333.3333'].map((fixedSellingPrice) =>
        service.configure(
          p.productId,
          p.variantId,
          {
            pricingMode: 'FIXED',
            fixedSellingPrice,
            components: [
              {
                componentType: 'OTHER',
                name: 'Matching',
                amount: fixedSellingPrice,
              },
            ],
          },
          actor,
        ),
      ),
    );
    const config = await service.get(p.productId, p.variantId);
    const components = await service.components(
      p.productId,
      p.variantId,
      page(),
    );
    expect(
      config.pricing!.fixedSellingPrice!.eq(components.items[0]!.amount),
    ).toBe(true);
    const events = await prisma.authAuditEvent.findMany({
      where: {
        targetId: config.pricing!.id,
        eventType: 'pricing.configuration.updated',
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(events).toHaveLength(3);
    const metadata = events.map(
      (event) =>
        event.metadata as {
          before: { pricing: { fixedSellingPrice: string } };
          after: { pricing: { fixedSellingPrice: string } };
        },
    );
    expect(metadata[0]!.before.pricing.fixedSellingPrice).toBe('1000');
    expect(metadata[1]!.before).toEqual(metadata[0]!.after);
    expect(metadata[2]!.before).toEqual(metadata[1]!.after);
  });
  it('prevents concurrent duplicate component creation', async () => {
    const p = await product();
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        service.saveComponent(
          p.productId,
          p.variantId,
          undefined,
          { componentType: 'STONE', name: 'Same', amount: '1' },
          actor,
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (await service.components(p.productId, p.variantId, page())).total,
    ).toBe(1);
  });
  it('honors checkout shared parent locks even when changing only a child making rule', async () => {
    const p = await product();
    const version = (await service.get(p.productId, p.variantId))
      .makingChargeVersion;
    let pending: Promise<unknown> | undefined;
    let completed = false;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT v."id" FROM "ProductVariant" v JOIN "Product" p ON p."id" = v."productId" WHERE v."id" = ${p.variantId}::uuid FOR SHARE OF v, p`;
      pending = service
        .saveMakingCharges(
          p.productId,
          p.variantId,
          {
            method: 'PER_GRAM',
            chargeValue: '99',
            expectedMakingChargeVersion: version,
          },
          actor,
        )
        .then((result) => {
          completed = true;
          return result;
        });
      // Wait until PostgreSQL reports the writer blocked on a row lock, rather than
      // relying on timing to infer that the request has reached the database.
      let blocked = false;
      const deadline = Date.now() + 3000;
      while (!blocked && Date.now() < deadline) {
        const waiters = await admin.query<{ blocked: boolean }>(
          "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock' AND query LIKE '%FOR UPDATE OF v, p%') AS blocked",
          [databaseName],
        );
        blocked = waiters.rows[0]!.blocked;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      expect(completed).toBe(false);
      expect(
        (
          await tx.productMakingChargeRule.findUniqueOrThrow({
            where: { productId: p.productId },
          })
        ).chargeValue.toString(),
      ).toBe('10');
    });
    await pending;
    expect(completed).toBe(true);
    expect(
      (await service.makingCharges(
        p.productId,
        p.variantId,
      ))!.chargeValue.toString(),
    ).toBe('99');
  });
  it('audits HTTP mutations with actor, session, request context, scoped target and before/after states', async () => {
    const p = await product();
    await request(app.getHttpServer())
      .put(base(p.productId, p.variantId))
      .set('Authorization', `Bearer ${tokens['ADMIN']}`)
      .set('User-Agent', 'pricing-http-integration')
      .send({ pricingMode: 'FIXED', fixedSellingPrice: '2000.1234' })
      .expect(200);
    const config = await service.get(p.productId, p.variantId);
    const event = await prisma.authAuditEvent.findFirstOrThrow({
      where: { targetId: config.pricing!.id },
    });
    expect(event).toMatchObject({
      actorAdminUserId: actor.subjectId,
      sessionId: actor.sessionId,
      targetType: 'VariantPricing',
      userAgent: 'pricing-http-integration',
      metadata: {
        productId: p.productId,
        variantId: p.variantId,
        before: { pricing: { fixedSellingPrice: '1000' } },
        after: { pricing: { fixedSellingPrice: '2000.1234' } },
      },
    });
    expect(event.ipAddress).toBeTruthy();
    expect(event.createdAt).toBeInstanceOf(Date);
    expect(JSON.stringify(event.metadata)).not.toContain(tokens['ADMIN']);
  });
  it('keeps existing rate selection and normalization authoritative after admin configuration', async () => {
    const p = await product('GOLD_18K');
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'DYNAMIC' },
      actor,
    );
    await prisma.metalRate.create({
      data: {
        metalCategory: 'GOLD_18K',
        rateAmount: '1000',
        basisWeight: '1000',
        basisUnit: 'MILLIGRAM',
        effectiveAt: new Date('2020-01-01'),
      },
    });
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '2510.00',
    });
    const active = await prisma.metalRate.create({
      data: {
        metalCategory: 'GOLD_18K',
        rateAmount: '2000',
        basisWeight: '1',
        basisUnit: 'GRAM',
        effectiveAt: new Date('2021-01-01'),
      },
    });
    await prisma.metalRate.create({
      data: {
        metalCategory: 'GOLD_18K',
        rateAmount: '9999',
        basisWeight: '1',
        basisUnit: 'GRAM',
        effectiveAt: new Date('2099-01-01'),
      },
    });
    expect(await service.preview(p.productId, p.variantId)).toMatchObject({
      unitPrice: '5010.00',
      breakdown: { metalRateId: active.id },
    });
  });
  it('refreshes carts, rejects stale acknowledgements, preserves snapshots and has no pricing inventory side effects', async () => {
    const p = await product();
    const db = prisma as unknown as PrismaService;
    const config = new ConfigService(configuration) as ConfigService<
      EnvironmentVariables,
      true
    >;
    const inventory = new InventoryService(db);
    const carts = new CartService(db, pricing, new CartTokenService(), config);
    const checkout = new CheckoutService(
      db,
      carts,
      pricing,
      inventory,
      new CheckoutPriceAcknowledgementService(config),
      config,
    );
    await inventory.stockIn(p.variantId, 3);
    const cart = await carts.createGuestCart();
    await carts.addItem(cart.guestToken, p.variantId, 1);
    const pickup = {
      fulfilmentMethod: 'SHOWROOM_PICKUP' as const,
      contact: { recipientName: 'Pricing Tester', phone: '+919876543210' },
    };
    const old = await checkout.preview(cart.guestToken, pickup);
    const before = await state();
    await service.configure(
      p.productId,
      p.variantId,
      { pricingMode: 'FIXED', fixedSellingPrice: '2000' },
      actor,
    );
    expect(await state()).toEqual(before);
    expect(await carts.getGuestCart(cart.guestToken)).toMatchObject({
      items: [{ pricing: { unitPrice: '2000.00' } }],
    });
    const changed = await checkout.confirm(cart.guestToken, randomUUID(), {
      ...pickup,
      priceAcknowledgementToken: old.priceAcknowledgement.token,
    });
    expect(changed).toMatchObject({
      code: 'PRICE_CHANGED',
      latestPricing: { total: '2000.00' },
    });
    expect(await prisma.order.count()).toBe(before.orders);
    expect(await prisma.inventoryReservation.count()).toBe(before.reservations);
    const refreshed = await checkout.preview(cart.guestToken, pickup);
    const confirmed = await checkout.confirm(cart.guestToken, randomUUID(), {
      ...pickup,
      priceAcknowledgementToken: refreshed.priceAcknowledgement.token,
    });
    if ('code' in confirmed)
      throw new Error('Fresh acknowledgement should permit checkout');
    const snapshot = await prisma.orderItem.findFirstOrThrow({
      where: { order: { publicId: confirmed.orderId } },
    });
    expect(snapshot.unitPrice.toFixed(2)).toBe('2000.00');
    const stable = await state();
    await service.configure(
      p.productId,
      p.variantId,
      {
        pricingMode: 'DYNAMIC',
        makingChargeRule: {
          method: 'PERCENTAGE_OF_METAL_VALUE',
          chargeValue: '20',
        },
        expectedMakingChargeVersion: (
          await service.get(p.productId, p.variantId)
        ).makingChargeVersion,
        components: [{ componentType: 'STONE', name: 'Ruby', amount: '500' }],
      },
      actor,
    );
    expect(await state()).toEqual(stable);
    expect(
      await prisma.orderItem.findUnique({ where: { id: snapshot.id } }),
    ).toEqual(snapshot);
    const order = await prisma.order.findUniqueOrThrow({
      where: { publicId: confirmed.orderId },
    });
    expect(order.total.toFixed(2)).toBe('2000.00');
  });
});
