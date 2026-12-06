import {
  NotFoundException,
  UnauthorizedException,
  ValidationPipe,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import {
  AccessGuardService,
  AdminAuthGuard,
  PermissionGuard,
} from '../src/features/auth/auth.guards.js';
import { ROLE_PERMISSION_MAP } from '../src/features/auth/rbac.constants.js';
import { AdminPricingController } from '../src/features/admin-pricing/admin-pricing.controller.js';
import { AdminPricingGuard } from '../src/features/admin-pricing/admin-pricing.guard.js';
import { AdminPricingService } from '../src/features/admin-pricing/admin-pricing.service.js';

const productId = '10000000-0000-4000-8000-000000000001';
const variantId = '10000000-0000-4000-8000-000000000002';
const childId = '10000000-0000-4000-8000-000000000003';
const base = `/api/v1/admin/pricing/products/${productId}/variants/${variantId}`;
const fixed = { pricingMode: 'FIXED', fixedSellingPrice: '100.1234' };
const component = { componentType: 'STONE', name: 'Ruby', amount: '12.3456' };
const stone = {
  stoneType: 'Ruby',
  quantity: 2,
  totalStoneWeight: '1',
  weightUnit: 'CARAT',
};
const routes = [
  ['get', '', null],
  ['put', '', fixed],
  ['get', '/preview', null],
  ['get', '/components', null],
  ['post', '/components', component],
  ['patch', `/components/${childId}`, { amount: '2' }],
  ['delete', `/components/${childId}`, null],
  ['get', '/making-charges', null],
  [
    'put',
    '/making-charges',
    {
      method: 'PER_GRAM',
      chargeValue: '10',
      expectedMakingChargeVersion: 'a'.repeat(64),
    },
  ],
  ['get', '/stones', null],
  ['post', '/stones', stone],
  ['patch', `/stones/${childId}`, { quantity: 3 }],
  ['delete', `/stones/${childId}`, null],
] as const;

describe('Admin pricing HTTP boundary', () => {
  let app: INestApplication;
  const service = Object.fromEntries(
    [
      'get',
      'configure',
      'preview',
      'components',
      'saveComponent',
      'removeComponent',
      'makingCharges',
      'saveMakingCharges',
      'stones',
      'saveStone',
      'removeStone',
    ].map((method) => [method, vi.fn().mockResolvedValue({ id: childId })]),
  );
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [AdminPricingController],
      providers: [
        AdminAuthGuard,
        AdminPricingGuard,
        PermissionGuard,
        { provide: AdminPricingService, useValue: service },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate(req: { headers: { authorization?: string } }) {
              const role = req.headers.authorization?.slice(7);
              if (!role || role === 'invalid')
                throw new UnauthorizedException();
              const roleCodes =
                role === 'MULTIPLE'
                  ? ['CATALOGUE_MANAGER', 'INVENTORY_MANAGER']
                  : role === 'NONE'
                    ? []
                    : [role];
              // An unrelated role with accidentally assigned pricing permissions must still fail.
              const permissions =
                role === 'MULTIPLE' ||
                role === 'UNRELATED' ||
                role === 'ADMIN_UNRELATED_PERMISSION'
                  ? ['pricing.read', 'pricing.update']
                  : role === 'ADMIN_NO_PERMISSION'
                    ? []
                    : (ROLE_PERMISSION_MAP[
                        role as keyof typeof ROLE_PERMISSION_MAP
                      ] ?? []);
              return {
                subjectId: productId,
                subjectType: 'ADMIN',
                sessionId: variantId,
                roleCodes:
                  role === 'ADMIN_NO_PERMISSION'
                    ? ['ADMIN']
                    : role === 'ADMIN_UNRELATED_PERMISSION'
                      ? ['ADMIN', 'CATALOGUE_MANAGER']
                      : roleCodes,
                permissions: new Set(permissions),
                rolePermissions:
                  role === 'ADMIN_UNRELATED_PERMISSION'
                    ? new Map([
                        ['ADMIN', new Set<string>()],
                        [
                          'CATALOGUE_MANAGER',
                          new Set(['pricing.read', 'pricing.update']),
                        ],
                      ])
                    : new Map(
                        (role === 'ADMIN_NO_PERMISSION'
                          ? ['ADMIN']
                          : roleCodes
                        ).map((code) => [code, new Set(permissions)]),
                      ),
              };
            },
          },
        },
      ],
    }).compile();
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
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['SUPER_ADMIN', 'ADMIN'])(
    '%s can access every pricing operation',
    async (role) => {
      for (const [method, path, payload] of routes) {
        const call = request(app.getHttpServer())
          [method](base + path)
          .set('Authorization', `Bearer ${role}`);
        if (payload) call.send(payload);
        await call.expect(method === 'post' ? 201 : 200);
      }
    },
  );
  it.each([
    'CATALOGUE_MANAGER',
    'INVENTORY_MANAGER',
    'ORDER_MANAGER',
    'CUSTOMER_SUPPORT',
    'NONE',
    'MULTIPLE',
    'UNRELATED',
    'ADMIN_NO_PERMISSION',
    'ADMIN_UNRELATED_PERMISSION',
  ])('%s cannot access any pricing operation', async (role) => {
    for (const [method, path, payload] of routes) {
      const call = request(app.getHttpServer())
        [method](base + path)
        .set('Authorization', `Bearer ${role}`);
      if (payload) call.send(payload);
      await call.expect(403);
    }
    for (const mock of Object.values(service))
      expect(mock).not.toHaveBeenCalled();
  });
  it.each(['', 'invalid'])(
    'requires valid authentication for every operation (%s)',
    async (token) => {
      for (const [method, path, payload] of routes) {
        const call = request(app.getHttpServer())[method](base + path);
        if (token) call.set('Authorization', `Bearer ${token}`);
        if (payload) call.send(payload);
        await call.expect(401);
      }
    },
  );
  it('forwards actor, session and request context with fixed precision', async () => {
    await request(app.getHttpServer())
      .put(base)
      .set('Authorization', 'Bearer ADMIN')
      .set('User-Agent', 'pricing-e2e')
      .send(fixed)
      .expect(200);
    expect(service['configure']).toHaveBeenCalledWith(
      productId,
      variantId,
      expect.objectContaining(fixed),
      expect.objectContaining({ subjectId: productId, sessionId: variantId }),
      expect.objectContaining({ userAgent: 'pricing-e2e' }),
    );
  });
  it.each([
    { pricingMode: 'INSPECTION_REQUIRED' },
    { pricingMode: 'FLOATING' },
    { pricingMode: 'FIXED' },
    ...[12, '-1', '1e3', 'NaN', '1.23456', null].map((fixedSellingPrice) => ({
      ...fixed,
      fixedSellingPrice,
    })),
    { ...fixed, currencyCode: 'USD' },
    { ...fixed, makingChargeRule: null },
    { ...fixed, makingChargeRule: [] },
    { ...fixed, components: null },
    { ...fixed, components: [[]] },
    { ...fixed, components: [null] },
    { ...fixed, components: [{ ...component, amount: 123 }] },
    { ...fixed, unknown: 'field' },
  ])('rejects invalid configuration DTO %j', async (payload) => {
    await request(app.getHttpServer())
      .put(base)
      .set('Authorization', 'Bearer ADMIN')
      .send(payload)
      .expect(400);
    expect(service['configure']).not.toHaveBeenCalled();
  });
  it('validates UUIDs on every scoped parameter', async () => {
    for (const path of [
      base.replace(productId, 'bad'),
      base.replace(variantId, 'bad'),
      `${base}/components/bad`,
      `${base}/stones/bad`,
    ]) {
      await request(app.getHttpServer())
        [
          path.includes('/components/') || path.includes('/stones/')
            ? 'delete'
            : 'get'
        ](path)
        .set('Authorization', 'Bearer ADMIN')
        .expect(400);
    }
  });
  it('returns 404 for missing or incorrectly scoped resources', async () => {
    service['get']!.mockRejectedValueOnce(
      new NotFoundException('Variant not found for product'),
    );
    await request(app.getHttpServer())
      .get(base)
      .set('Authorization', 'Bearer ADMIN')
      .expect(404);
  });
  it('returns inspection-required preview without mutation', async () => {
    const result = {
      variantId,
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    };
    service['preview']!.mockResolvedValueOnce(result);
    await request(app.getHttpServer())
      .get(`${base}/preview`)
      .set('Authorization', 'Bearer ADMIN')
      .expect(200, result);
    expect(service['configure']).not.toHaveBeenCalled();
  });
  it.each([
    { quantity: 0 },
    { quantity: '2' },
    { weightUnit: 'OUNCE' },
    { totalStoneWeight: -1 },
    { diamond: { cut: 'Round' } },
    { diamond: [] },
  ])('rejects invalid stone DTO %j', async (override) => {
    await request(app.getHttpServer())
      .post(`${base}/stones`)
      .set('Authorization', 'Bearer ADMIN')
      .send({ ...stone, ...override })
      .expect(400);
  });
  it.each(['/components', '/stones'])(
    'validates pagination for %s',
    async (path) => {
      await request(app.getHttpServer())
        .get(base + path)
        .query({ page: 0, limit: 101 })
        .set('Authorization', 'Bearer ADMIN')
        .expect(400);
    },
  );
  it('documents all thirteen protected operations', () => {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    const operations = Object.values(doc.paths).flatMap((path) =>
      Object.values(path),
    );
    expect(operations).toHaveLength(13);
    for (const operation of operations)
      expect(operation.security).toEqual([{ bearer: [] }]);
    expect(doc.components?.schemas?.['ConfigurePricingDto']).toBeDefined();
    expect(doc.components?.schemas?.['DiamondSpecificationDto']).toBeDefined();
  });
});
