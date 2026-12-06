import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CatalogueController } from '../src/features/catalogue/catalogue.controller.js';
import { CatalogueService } from '../src/features/catalogue/catalogue.service.js';
import { CatalogueMediaService } from '../src/features/catalogue/catalogue-media.service.js';
import { MediaLifecycleService } from '../src/features/catalogue/media-lifecycle.service.js';
import {
  AccessGuardService,
  AdminAuthGuard,
  PermissionGuard,
} from '../src/features/auth/auth.guards.js';
import { ConflictException, UnauthorizedException } from '@nestjs/common';
import { CataloguePricingGuard } from '../src/features/catalogue/catalogue-pricing.guard.js';

describe('catalogue API boundary', () => {
  let app: INestApplication;
  const service = {
    createProduct: vi.fn(() => ({ id: 'created' })),
    listProducts: vi.fn(() => ({ items: [] })),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CatalogueController],
      providers: [
        AdminAuthGuard,
        PermissionGuard,
        CataloguePricingGuard,
        { provide: CatalogueService, useValue: service },
        { provide: CatalogueMediaService, useValue: {} },
        { provide: MediaLifecycleService, useValue: { syncProduct: vi.fn() } },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate: vi.fn(
              (req: { headers: { authorization?: string } }) => {
                if (!req.headers.authorization)
                  throw new UnauthorizedException();
                return {
                  subjectId: 'test',
                  subjectType: 'ADMIN',
                  sessionId: 'session',
                  roleCodes:
                    req.headers.authorization === 'Bearer admin'
                      ? ['ADMIN']
                      : ['CATALOGUE_MANAGER'],
                  rolePermissions: new Map([
                    [
                      'ADMIN',
                      new Set(
                        req.headers.authorization === 'Bearer admin'
                          ? ['pricing.read', 'pricing.update']
                          : [],
                      ),
                    ],
                  ]),
                  permissions: new Set(
                    ['Bearer manager', 'Bearer admin'].includes(
                      req.headers.authorization,
                    )
                      ? ['catalogue.create', 'catalogue.read']
                      : ['inventory.read'],
                  ),
                };
              },
            ),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });
  it('rejects unauthenticated creation', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .send({})
      .expect(401);
  });
  it('rejects creation by an unrelated role', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .set('Authorization', 'Bearer inventory')
      .send({})
      .expect(403);
  });
  it('rejects malformed product DTOs', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .set('Authorization', 'Bearer admin')
      .send({ name: 'Missing required configuration' })
      .expect(400);
    expect(service.createProduct).not.toHaveBeenCalled();
  });
  it('permits authorized creation', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .set('Authorization', 'Bearer admin')
      .send({
        categoryId: '10000000-0000-4000-8000-000000000001',
        name: 'Ring',
        slug: 'ring',
        description: '',
        metalCategory: 'SILVER',
        fulfilmentType: 'READY_TO_SHIP',
        initialVariant: {
          sku: 'R1',
          netMetalWeight: '1',
          weightUnit: 'GRAM',
          pricing: { pricingMode: 'FIXED', fixedSellingPrice: '100' },
        },
        makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
      })
      .expect(201);
  });
  it('rejects catalogue-only creation before invoking the service', async () => {
    const calls = service.createProduct.mock.calls.length;
    await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .set('Authorization', 'Bearer manager')
      .send({})
      .expect(403);
    expect(service.createProduct.mock.calls).toHaveLength(calls);
  });
  it('accepts automatic slugs and preserves structured SKU conflicts over HTTP', async () => {
    const input = {
      categoryId: '10000000-0000-4000-8000-000000000001',
      name: 'Ring',
      description: '',
      metalCategory: 'SILVER',
      fulfilmentType: 'MADE_TO_ORDER',
      initialVariant: {
        sku: '54333',
        netMetalWeight: '1',
        weightUnit: 'GRAM',
        pricing: { pricingMode: 'FIXED', fixedSellingPrice: '100' },
      },
      makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
    };
    await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(201);
    const message = 'SKU 54333 is already in use. Enter a different SKU.';
    service.createProduct.mockImplementationOnce(() => {
      throw new ConflictException({
        statusCode: 409,
        message,
        fieldErrors: { sku: message },
      });
    });
    const result = await request(app.getHttpServer())
      .post('/api/v1/admin/catalogue/products')
      .set('Authorization', 'Bearer admin')
      .send(input)
      .expect(409);
    expect(result.body).toEqual({
      statusCode: 409,
      message,
      fieldErrors: { sku: message },
    });
  });
  it('validates UUID parameters before querying', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/admin/catalogue/products/nope')
      .set('Authorization', 'Bearer manager')
      .expect(400);
  });
});
