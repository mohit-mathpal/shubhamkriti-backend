import './disposable-database.js';
import { ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { AdminPricingModule } from '../../src/features/admin-pricing/admin-pricing.module.js';
import { AdminPricingService } from '../../src/features/admin-pricing/admin-pricing.service.js';
import { AccessGuardService } from '../../src/features/auth/auth.guards.js';
import type { AuthenticatedRequest } from '../../src/features/auth/auth.types.js';
import { ROLE_PERMISSION_MAP } from '../../src/features/auth/rbac.constants.js';
import { syncRbacDefinitions } from '../../src/features/auth/rbac-seed.js';
import { TokenService } from '../../src/features/auth/token.service.js';
import { CatalogueModule } from '../../src/features/catalogue/catalogue.module.js';
import { CatalogueService } from '../../src/features/catalogue/catalogue.service.js';
import { historicalRoles, HISTORICAL_ROLES } from './historical-roles.js';
import type { AuthenticatedPrincipal } from '../../src/features/auth/auth.types.js';
import { ImageStorage } from '../../src/features/catalogue/image-storage.service.js';
import { MemoryImages } from './memory-images.js';
import { CloudinaryImageStorage } from '../../src/features/catalogue/cloudinary-image-storage.service.js';
import type { ProductDto } from '../../src/features/catalogue/catalogue.dto.js';

export const authorizationConfig = {
  JWT_ACCESS_SECRET: 'catalogue-boundary-secret-at-least-32-characters',
  JWT_ISSUER: 'catalogue-boundary-tests',
  JWT_AUDIENCE: 'catalogue-boundary-tests',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  OTP_DELIVERY_ADAPTER: 'development',
  PASSWORD_RESET_DELIVERY_ADAPTER: 'development',
};

export async function catalogueAuthorizationFixture(
  overrides: {
    imageStorage?: ImageStorage;
    cloudinary?: CloudinaryImageStorage;
  } = {},
) {
  const url = new URL(process.env.TEST_POSTGRES_ADMIN_URL ?? '');
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  )
    throw new Error('Only disposable loopback PostgreSQL 18 is permitted');
  const admin = new Client({ connectionString: url.toString() });
  await admin.connect();
  const version = await admin.query<{ version: number }>(
    "SELECT current_setting('server_version_num')::int / 10000 AS version",
  );
  if (version.rows[0]!.version !== 18) {
    await admin.end();
    throw new Error('PostgreSQL 18 required');
  }
  const database = `pricing_boundary_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE "${database}"`);
  url.pathname = `/${database}`;
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url.toString() }),
  });
  const cleanup = async () => {
    await prisma.$disconnect();
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.end();
  };
  try {
    if (process.env.BROWSER_SQL_MIGRATIONS === 'true') {
      const databaseClient = new Client({ connectionString: url.toString() });
      await databaseClient.connect();
      try {
        const root = new URL('../../prisma/migrations/', import.meta.url);
        const migrations = (await readdir(root, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .sort();
        for (const migration of migrations) {
          await databaseClient.query(
            await readFile(new URL(`${migration}/migration.sql`, root), 'utf8'),
          );
        }
      } finally {
        await databaseClient.end();
      }
    } else
      execFileSync(
        process.execPath,
        [
          fileURLToPath(
            new URL(
              '../../node_modules/prisma/build/index.js',
              import.meta.url,
            ),
          ),
          'migrate',
          'deploy',
        ],
        {
          cwd: fileURLToPath(new URL('../../', import.meta.url)),
          env: {
            ...process.env,
            DATABASE_URL: url.toString(),
            DIRECT_URL: url.toString(),
          },
          windowsHide: true,
          stdio: 'pipe',
          timeout: 60000,
        },
      );
    const storage = new MemoryImages();
    const builder = Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [() => ({ ...authorizationConfig, NODE_ENV: 'test' })],
        }),
        CatalogueModule,
        AdminPricingModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(ImageStorage)
      .useValue(overrides.imageStorage ?? storage);
    if (overrides.cloudinary)
      builder
        .overrideProvider(CloudinaryImageStorage)
        .useValue(overrides.cloudinary);
    const module = await builder.compile();
    const app = module.createNestApplication();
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
    await syncRbacDefinitions(prisma);
    await historicalRoles(prisma);
    const tokens = module.get(TokenService);
    const access = module.get(AccessGuardService);
    async function staff(codes: string[]) {
      const roles = await prisma.role.findMany({
        where: { code: { in: codes } },
      });
      const user = await prisma.adminUser.create({
        data: {
          email: `${randomUUID()}@catalogue-boundary.test`,
          name: 'Boundary tester',
          passwordHash: 'unused',
          roles: { create: roles.map((role) => ({ roleId: role.id })) },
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
      const token = tokens.createAccessToken({
        subjectType: 'ADMIN',
        subjectId: user.id,
        sessionId: session.id,
      });
      const principal: AuthenticatedPrincipal = codes.some(
        (code) => code === 'ADMIN' || code === 'SUPER_ADMIN',
      )
        ? await access.authenticate(
            {
              headers: { authorization: `Bearer ${token}` },
            } as AuthenticatedRequest,
            'ADMIN',
          )
        : {
            subjectId: user.id,
            subjectType: 'ADMIN',
            sessionId: session.id,
            permissions: new Set([
              'catalogue.read',
              'catalogue.update',
              'catalogue.create',
              'catalogue.media.manage',
              'catalogue.archive',
            ]),
            roleCodes: codes,
            rolePermissions: new Map(),
          };
      return { user, session, token, principal };
    }
    const users: Record<string, Awaited<ReturnType<typeof staff>>> = {};
    for (const code of [
      ...Object.keys(ROLE_PERMISSION_MAP),
      ...HISTORICAL_ROLES,
    ])
      users[code] = await staff([code]);
    users['NONE'] = await staff([]);
    users['MULTIPLE'] = await staff([
      'CATALOGUE_MANAGER',
      'INVENTORY_MANAGER',
      'ORDER_MANAGER',
      'CUSTOMER_SUPPORT',
    ]);
    const catalogue = module.get(CatalogueService);
    const pricing = module.get(AdminPricingService);
    const category = await catalogue.saveCategory(
      undefined,
      { name: 'Boundary rings', slug: 'boundary-rings' },
      users['ADMIN']!.principal,
    );
    const input = () =>
      ({
        categoryId: category.id,
        jewelleryGroupIds: ['00000000-0000-4000-8000-000000000003'],
        name: 'Boundary ring',
        slug: `ring-${randomUUID()}`,
        description: 'Authorization fixture',
        metalCategory: 'SILVER',
        fulfilmentType: 'READY_TO_SHIP',
        initialVariant: {
          sku: randomUUID(),
          netMetalWeight: '2.5',
          weightUnit: 'GRAM',
          pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000' },
        },
        makingChargeRule: { method: 'PER_GRAM', chargeValue: '10' },
      }) satisfies ProductDto;
    const product = () =>
      catalogue.createProduct(input(), users['ADMIN']!.principal);
    const state = async () => ({
      categories: await prisma.category.findMany({ orderBy: { id: 'asc' } }),
      media: await prisma.productMedia.findMany({ orderBy: { id: 'asc' } }),
      products: await prisma.product.findMany({ orderBy: { id: 'asc' } }),
      variants: await prisma.productVariant.findMany({
        orderBy: { id: 'asc' },
      }),
      pricing: await prisma.variantPricing.findMany({ orderBy: { id: 'asc' } }),
      making: await prisma.productMakingChargeRule.findMany({
        orderBy: { id: 'asc' },
      }),
      components: await prisma.variantPriceComponent.findMany({
        orderBy: { id: 'asc' },
      }),
      stones: await prisma.variantStone.findMany({ orderBy: { id: 'asc' } }),
      diamonds: await prisma.diamondSpecification.findMany({
        orderBy: { id: 'asc' },
      }),
      audits: await prisma.authAuditEvent.count(),
    });
    return {
      app,
      prisma,
      catalogue,
      pricing,
      users,
      staff,
      access,
      category,
      input,
      product,
      state,
      storage,
      async close() {
        await app.close();
        await cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export type CatalogueAuthorizationFixture = Awaited<
  ReturnType<typeof catalogueAuthorizationFixture>
>;
