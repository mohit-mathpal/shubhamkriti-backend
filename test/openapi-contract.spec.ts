import { Test } from '@nestjs/testing';
import {
  SwaggerModule,
  DocumentBuilder,
  type OpenAPIObject,
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import sharp from 'sharp';
import { MemoryImages } from './helpers/memory-images.js';
import { readFile } from 'node:fs/promises';
import { Prisma } from '../src/generated/prisma/client.js';
import { CatalogueController } from '../src/features/catalogue/catalogue.controller.js';
import { CatalogueService } from '../src/features/catalogue/catalogue.service.js';
import { CatalogueMediaService } from '../src/features/catalogue/catalogue-media.service.js';
import { CataloguePricingGuard } from '../src/features/catalogue/catalogue-pricing.guard.js';
import { AdminAuthController } from '../src/features/auth/admin-auth.controller.js';
import { CustomerAuthController } from '../src/features/auth/customer-auth.controller.js';
import { AdminAuthService } from '../src/features/auth/admin-auth.service.js';
import { CustomerAuthService } from '../src/features/auth/customer-auth.service.js';
import { CustomerPasswordService } from '../src/features/auth/customer-password.service.js';
import { SessionService } from '../src/features/auth/session.service.js';
import {
  AdminAuthGuard,
  CustomerAuthGuard,
  PermissionGuard,
} from '../src/features/auth/auth.guards.js';
import { TokenService } from '../src/features/auth/token.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { AuditService } from '../src/features/auth/audit.service.js';
import type { OtpService } from '../src/features/auth/otp.service.js';
import type { RegistrationGrantService } from '../src/features/auth/registration-grant.service.js';
import type { EnvironmentVariables } from '../src/config/environment.validation.js';

// Real controllers, Swagger generation, JSON serialization and relevant service
// projections. Persistence and delivery are substituted; no DB is initialized.
describe('OpenAPI wire response contracts', () => {
  let app: INestApplication;
  let document: OpenAPIObject;
  const id = '11111111-1111-4111-8111-111111111111';
  const dates = {
    createdAt: new Date('2026-11-01'),
    updatedAt: new Date('2026-11-01'),
  };
  const actor = {
    subjectId: id,
    subjectType: 'ADMIN' as const,
    sessionId: id,
    roleCodes: ['ADMIN'],
    permissions: new Set(['pricing.read', 'pricing.update']),
    rolePermissions: new Map([
      ['ADMIN', new Set(['pricing.read', 'pricing.update'])],
    ]),
  };
  const category = {
    id,
    name: 'Rings',
    slug: 'rings',
    description: null,
    parentId: null,
    status: 'ACTIVE',
    ...dates,
  };
  const product = {
    id,
    categoryId: id,
    jewelleryGroups: [],
    name: 'Ring',
    slug: 'ring',
    description: 'Ring',
    metalCategory: 'SILVER',
    fulfilmentType: 'READY_TO_SHIP',
    status: 'ACTIVE',
    ...dates,
  };
  const variant = {
    id,
    productId: id,
    sku: 'RING',
    netMetalWeight: new Prisma.Decimal(2),
    weightUnit: 'GRAM',
    isDefault: true,
    isActive: true,
    optionSelections: [],
    stones: [{ stoneType: 'Diamond', totalStoneWeight: new Prisma.Decimal('0.25') }],
    inventory: null,
    pricing: {
      id,
      variantId: id,
      pricingMode: 'FIXED',
      fixedSellingPrice: new Prisma.Decimal(100),
      currencyCode: 'INR',
      ...dates,
    },
    ...dates,
  };
  const detail = {
    ...product,
    category,
    variants: [variant],
    media: [],
    options: [
      {
        id,
        productId: id,
        name: 'Size',
        values: [{ id, productId: id, optionId: id, value: 'M' }],
      },
    ],
    makingChargeRule: {
      id,
      productId: id,
      method: 'FIXED_PER_PIECE',
      chargeValue: new Prisma.Decimal(1),
      currencyCode: 'INR',
      ...dates,
    },
  };
  const media = {
    id,
    productId: id,
    mediaUrl: `/media/${'a'.repeat(32)}.png`,
    mediaType: 'IMAGE',
    altText: 'Ring',
    displayOrder: 0,
    isPrimary: true,
    storageProvider: 'local',
    cloudinaryPublicId: null,
    cloudinaryAssetId: null,
    version: null,
    deliveryType: null,
    width: null,
    height: null,
    format: null,
    byteSize: null,
    processingStatus: 'READY',
    ...dates,
  };
  const input = {
    categoryId: id,
    name: 'Ring',
    slug: 'ring',
    description: 'Ring',
    metalCategory: 'SILVER',
    fulfilmentType: 'READY_TO_SHIP',
    initialVariant: {
      sku: 'RING',
      netMetalWeight: '2',
      weightUnit: 'GRAM',
      pricing: { pricingMode: 'FIXED', fixedSellingPrice: '100' },
    },
    makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '1' },
  };
  beforeAll(async () => {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      authSession: {
        create: vi.fn(async () => ({ id, sessionIdentifier: id })),
      },
      product: {
        findUnique: vi.fn(async () => product),
        findMany: vi.fn(async () => [product]),
        count: vi.fn(async () => 1),
        create: vi.fn(async () => detail),
      },
      category: { findUnique: vi.fn(async () => category) },
      productMedia: {
        findFirst: vi.fn(async () => null),
        updateMany: vi.fn(async () => ({ count: 0 })),
        create: vi.fn(async ({ data }: any) => ({
          ...media,
          ...Object.fromEntries(
            Object.entries(data).filter(([, value]) => value !== undefined),
          ),
        })),
      },
      customerAccount: {
        findUnique: vi.fn(async () => ({
          id,
          status: 'ACTIVE',
          customer: { status: 'ACTIVE' },
        })),
        update: vi.fn(async () => ({})),
      },
    };
    const prisma = {
      ...tx,
      $transaction: (work: any) =>
        Array.isArray(work) ? Promise.all(work) : work(tx),
    } as unknown as PrismaService;
    const audit = {
      record: vi.fn(async () => {}),
      recordWith: vi.fn(async () => {}),
    } as unknown as AuditService;
    const config = new ConfigService({
      REFRESH_TOKEN_TTL_DAYS: 30,
      ACCESS_TOKEN_TTL_SECONDS: 900,
      JWT_ACCESS_SECRET: 'test-jwt-secret-with-at-least-32-characters',
      JWT_ISSUER: 'tests',
      JWT_AUDIENCE: 'tests',
      AUTH_HASH_PEPPER: 'test-token-hash-secret-at-least-32-characters',
    }) as ConfigService<EnvironmentVariables, true>;
    const sessions = new SessionService(
      prisma,
      new TokenService(config),
      audit,
      config,
    );
    const customer = new CustomerAuthService(
      prisma,
      { verify: async () => '+919876543210' } as unknown as OtpService,
      {
        issue: async () => ({
          registrationGrant: 'g'.repeat(43),
          registrationGrantExpiresAt: new Date('2026-12-01').toISOString(),
        }),
      } as unknown as RegistrationGrantService,
      sessions,
      audit,
    );
    const catalogue = new CatalogueService(prisma, audit);
    const module = await Test.createTestingModule({
      controllers: [
        AdminAuthController,
        CustomerAuthController,
        CatalogueController,
      ],
      providers: [
        {
          provide: AdminAuthService,
          useValue: {
            login: () =>
              sessions.create(
                { subjectId: id, subjectType: 'ADMIN' },
                { ipAddress: null, userAgent: null, deviceInfo: null },
              ),
            refresh: () =>
              sessions.create(
                { subjectId: id, subjectType: 'ADMIN' },
                { ipAddress: null, userAgent: null, deviceInfo: null },
              ),
          },
        },
        { provide: SessionService, useValue: sessions },
        { provide: CustomerAuthService, useValue: customer },
        { provide: CustomerPasswordService, useValue: {} },
        { provide: CatalogueService, useValue: catalogue },
        {
          provide: CatalogueMediaService,
          useValue: new CatalogueMediaService(
            prisma,
            catalogue,
            new MemoryImages(),
            audit,
          ),
        },
      ],
    })
      .overrideGuard(AdminAuthGuard)
      .useValue({
        canActivate: (context: any) => {
          context.switchToHttp().getRequest().auth = actor;
          return true;
        },
      })
      .overrideGuard(CustomerAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(CataloguePricingGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        transformOptions: { enableImplicitConversion: true },
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    document = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  function schema(path: string, method: string, status: number): any {
    return (document.paths[path] as any)[method].responses[status].content[
      'application/json'
    ].schema;
  }
  function matches(value: any, node: any): void {
    if (node.$ref)
      return matches(
        value,
        document.components!.schemas![node.$ref.split('/').at(-1)],
      );
    if (value === null && node.nullable) return;
    if (node.anyOf || node.oneOf) {
      const errors = (node.anyOf ?? node.oneOf).map((branch: any) => {
        try {
          matches(value, branch);
          return null;
        } catch (e) {
          return e;
        }
      });
      expect(errors.some((e: any) => e === null)).toBe(true);
      return;
    }
    if (node.allOf) {
      for (const branch of node.allOf) matches(value, branch);
      return;
    }
    if (node.enum) expect(node.enum).toContain(value);
    if (node.type === 'object' || node.properties) {
      expect(value).toBeTypeOf('object');
      for (const key of node.required ?? [])
        expect(value, `missing ${key}`).toHaveProperty(key);
      // No undocumented response fields in these fully specified wire schemas.
      for (const key of Object.keys(value)) {
        expect(node.properties, `undocumented ${key}`).toHaveProperty(key);
        matches(value[key], node.properties[key]);
      }
    } else if (node.type === 'array') {
      expect(Array.isArray(value)).toBe(true);
      for (const entry of value) matches(entry, node.items);
    } else if (node.type === 'integer')
      expect(Number.isInteger(value)).toBe(true);
    else if (node.type) expect(typeof value).toBe(node.type);
  }
  it.each(['login', 'refresh'])(
    'documents the actual SessionService JSON returned by staff %s',
    async (action) => {
      const response = await request(app.getHttpServer())
        .post(`/api/v1/admin/auth/${action}`)
        .send(
          action === 'login'
            ? { email: 'staff@example.test', password: 'password' }
            : { refreshToken: 'x'.repeat(43) },
        )
        .expect(200);
      matches(
        response.body,
        schema(`/api/v1/admin/auth/${action}`, 'post', 200),
      );
      expect(response.body.accessTokenExpiresInSeconds).toBe(900);
      expect(Object.keys(response.body).sort()).toEqual(
        [
          'sessionId',
          'accessToken',
          'accessTokenExpiresInSeconds',
          'refreshToken',
          'refreshTokenExpiresAt',
        ].sort(),
      );
    },
  );
  it.each(['LOGIN', 'REGISTER'])(
    'documents successful customer %s OTP wire responses',
    async (purpose) => {
      const response = await request(app.getHttpServer())
        .post('/api/v1/customer/auth/verify-otp')
        .send({ phoneNumber: '+919876543210', otp: '123456', purpose })
        .expect(200);
      matches(
        response.body,
        schema('/api/v1/customer/auth/verify-otp', 'post', 200),
      );
    },
  );
  it('documents the real catalogue list envelope and integer query parameters', async () => {
    const path = '/api/v1/admin/catalogue/products';
    const response = await request(app.getHttpServer())
      .get(path + '?page=2&limit=10')
      .expect(200);
    matches(response.body, schema(path, 'get', 200));
    expect(response.body).toMatchObject({ total: 1, page: 2, limit: 10 });
    const parameters = document.paths[path]!.get!.parameters as any[];
    for (const name of ['page', 'limit'])
      expect(parameters.find((p) => p.name === name).schema.type).toBe(
        'integer',
      );
  });
  it('documents product creation including decimal JSON, permission-dependent pricing, options and relations', async () => {
    const path = '/api/v1/admin/catalogue/products';
    const response = await request(app.getHttpServer())
      .post(path)
      .send(input)
      .expect(201);
    matches(response.body, schema(path, 'post', 201));
    expect(response.body.variants[0].netMetalWeight).toBe('2');
    expect(response.body.variants[0].stones).toEqual([
      { stoneType: 'Diamond', totalStoneWeight: '0.25' },
    ]);
  });
  it('documents the actual media upload response including nullable lifecycle fields', async () => {
    const path = '/api/v1/admin/catalogue/products/{productId}/media/upload';
    const response = await request(app.getHttpServer())
      .post(path.replace('{productId}', id))
      .field('altText', 'Ring')
      .field('displayOrder', '0')
      .attach(
        'file',
        await sharp({
          create: { width: 3, height: 2, channels: 3, background: '#bba260' },
        })
          .png()
          .toBuffer(),
        'ring.png',
      )
      .expect(201);
    matches(response.body, schema(path, 'post', 201));
    expect(response.body.processingStatus).toBe('READY');
  });
  it('response schemas contain no password, OTP, reset-token, hash or internal session secrets', () => {
    const serialized = JSON.stringify(document.components!.schemas);
    for (const key of [
      'passwordHash',
      'otpHash',
      'tokenHash',
      'resetToken',
      'refreshTokenHash',
      'tokenFamilyId',
    ])
      expect(serialized).not.toContain(`"${key}"`);
    const responseNames = [
      'SessionResponse',
      'StaffProfileResponse',
      'RecoveryAcceptedResponse',
      'PasswordResetResponse',
      'AdminProductPageResponse',
      'AdminProductDetailResponse',
      'AdminMediaResponse',
    ];
    for (const name of responseNames) {
      const model = document.components!.schemas![name] as any;
      expect(model).toBeDefined();
      for (const key of ['password', 'otp', 'token', 'newPassword'])
        expect(model.properties).not.toHaveProperty(key);
    }
    expect(
      (document.components!.schemas!.StaffProfileResponse as any).properties,
    ).not.toHaveProperty('accessToken');
  });
  it('checked-in generated response schemas and pagination match the current controllers', async () => {
    const exported = JSON.parse(
      await readFile(
        new URL('../contracts/openapi.json', import.meta.url),
        'utf8',
      ),
    );
    for (const name of [
      'SessionResponse',
      'CustomerAuthenticatedResponse',
      'CustomerRegistrationGrantResponse',
      'AdminProductPageResponse',
      'AdminProductDetailResponse',
      'AdminMediaResponse',
    ])
      expect(exported.components.schemas[name]).toEqual(
        document.components!.schemas![name],
      );
    expect(
      exported.paths['/api/v1/admin/catalogue/products'].get.parameters,
    ).toEqual(
      document.paths['/api/v1/admin/catalogue/products']!.get!.parameters,
    );
  });
});
