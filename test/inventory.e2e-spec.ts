import {
  ForbiddenException,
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
import { InventoryController } from '../src/features/inventory/inventory.controller.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';

const id = '10000000-0000-4000-8000-000000000001';
const base = '/api/v1/admin/inventory';
const item = {
  product: {
    id,
    name: 'Ring',
    slug: 'ring',
    status: 'DRAFT',
    fulfilmentType: 'READY_TO_SHIP',
  },
  variant: { id, sku: 'RING-1', isActive: true },
  inventory: null,
  stockStatus: 'NOT_INITIALIZED',
};

describe('Inventory HTTP read boundary', () => {
  let app: INestApplication;
  const service = {
    adjustStock: vi.fn(async () => ({
      id,
      variantId: id,
      quantityOnHand: 2,
      quantityReserved: 0,
      availableQuantity: 2,
    })),
    listMovements: vi.fn(async () => ({
      items: [],
      total: 0,
      page: 1,
      limit: 20,
    })),
    listOverview: vi.fn(async (query: { page: number; limit: number }) => ({
      items: [item],
      total: 1,
      page: query.page,
      limit: query.limit,
    })),
    getOverview: vi.fn(async (variantId: string) => {
      if (variantId !== id)
        throw new NotFoundException('Variant was not found');
      return item;
    }),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InventoryController],
      providers: [
        AdminAuthGuard,
        PermissionGuard,
        { provide: InventoryService, useValue: service },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate(req: { headers: { authorization?: string } }) {
              const role = req.headers.authorization?.slice(7);
              if (!role || role === 'expired')
                throw new UnauthorizedException();
              if (role === 'CUSTOMER' || role === 'LEGACY')
                throw new ForbiddenException();
              return {
                subjectId: id,
                subjectType: 'ADMIN',
                permissions: new Set(
                  role === 'DENIED'
                    ? []
                    : role === 'READ_ONLY'
                      ? ['inventory.read']
                      : role === 'ADJUST_ONLY'
                        ? ['inventory.adjust']
                        : ['inventory.read', 'inventory.adjust'],
                ),
              };
            },
          },
        },
      ],
    }).compile();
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
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => vi.clearAllMocks());

  it.each(['ADMIN', 'SUPER_ADMIN'])(
    'serves %s list/detail with no-store',
    async (role) => {
      const list = await request(app.getHttpServer())
        .get(base)
        .set('Authorization', `Bearer ${role}`)
        .expect(200)
        .expect('Cache-Control', 'no-store');
      expect(list.body).toEqual({
        items: [item],
        total: 1,
        page: 1,
        limit: 20,
      });
      await request(app.getHttpServer())
        .get(`${base}/variants/${id}`)
        .set('Authorization', `Bearer ${role}`)
        .expect(200)
        .expect('Cache-Control', 'no-store');
    },
  );
  it.each([
    ['', 401],
    ['expired', 401],
    ['DENIED', 403],
    ['CUSTOMER', 403],
    ['LEGACY', 403],
  ] as const)('rejects %s before reading inventory', async (token, status) => {
    for (const url of [base, `${base}/variants/${id}`]) {
      const call = request(app.getHttpServer()).get(url);
      if (token) call.set('Authorization', `Bearer ${token}`);
      await call.expect(status);
    }
    expect(service.listOverview).not.toHaveBeenCalled();
    expect(service.getOverview).not.toHaveBeenCalled();
  });
  it('passes bounded typed filters including false', async () => {
    await request(app.getHttpServer())
      .get(base)
      .query({
        page: 2,
        limit: 1,
        search: ' ring ',
        isActive: 'false',
        status: 'ARCHIVED',
        fulfilmentType: 'BOTH',
        stockStatus: 'OUT_OF_STOCK',
      })
      .set('Authorization', 'Bearer ADMIN')
      .expect(200);
    expect(service.listOverview).toHaveBeenCalledWith(
      expect.objectContaining({
        page: 2,
        limit: 1,
        search: 'ring',
        isActive: false,
        status: 'ARCHIVED',
        fulfilmentType: 'BOTH',
        stockStatus: 'OUT_OF_STOCK',
      }),
    );
  });
  it.each([
    'page=0',
    'limit=101',
    'isActive=anything',
    'stockStatus=LOW',
    'unknown=1',
  ])('rejects invalid filters %s', async (query) => {
    await request(app.getHttpServer())
      .get(`${base}?${query}`)
      .set('Authorization', 'Bearer ADMIN')
      .expect(400);
    expect(service.listOverview).not.toHaveBeenCalled();
  });
  it('distinguishes invalid UUID, missing variant and missing balance', async () => {
    await request(app.getHttpServer())
      .get(`${base}/variants/bad`)
      .set('Authorization', 'Bearer ADMIN')
      .expect(400);
    await request(app.getHttpServer())
      .get(`${base}/variants/10000000-0000-4000-8000-000000000002`)
      .set('Authorization', 'Bearer ADMIN')
      .expect(404);
    const detail = await request(app.getHttpServer())
      .get(`${base}/variants/${id}`)
      .set('Authorization', 'Bearer ADMIN')
      .expect(200);
    expect(detail.body.inventory).toBeNull();
  });
  it('keeps root mutation unsupported and exports inventory response schemas', async () => {
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', 'Bearer ADMIN')
      .send({})
      .expect(404);
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    expect(doc.paths[base]).toHaveProperty('get');
    expect(doc.components?.schemas).toHaveProperty('InventoryOverviewResponse');
    expect(
      doc.paths[`${base}/variants/{variantId}/adjustments`],
    ).toHaveProperty('post');
    expect(doc.components?.schemas).toHaveProperty(
      'InventoryMovementPageResponse',
    );
  });

  it('passes server actor and sanitized adjustment to the service', async () => {
    await request(app.getHttpServer())
      .post(`${base}/variants/${id}/adjustments`)
      .set('Authorization', 'Bearer ADMIN')
      .send({ operation: 'ADD', quantity: 2, reason: ' Opening count ' })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(service.adjustStock).toHaveBeenCalledWith(
      id,
      { operation: 'ADD', quantity: 2, reason: 'Opening count' },
      id,
    );
  });
  it.each(['READ_ONLY', 'ADJUST_ONLY', 'DENIED', 'CUSTOMER', 'LEGACY'])(
    'rejects adjustments from %s before mutation',
    async (token) => {
      await request(app.getHttpServer())
        .post(`${base}/variants/${id}/adjustments`)
        .set('Authorization', `Bearer ${token}`)
        .send({ operation: 'ADD', quantity: 1, reason: 'Count' })
        .expect(403);
      expect(service.adjustStock).not.toHaveBeenCalled();
    },
  );
  it('serves read-only history and validates its query', async () => {
    await request(app.getHttpServer())
      .get(`${base}/variants/${id}/movements?page=2&limit=5&movementType=SALE`)
      .set('Authorization', 'Bearer READ_ONLY')
      .expect(200)
      .expect('Cache-Control', 'no-store');
    expect(service.listMovements).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ page: 2, limit: 5, movementType: 'SALE' }),
    );
    await request(app.getHttpServer())
      .get(`${base}/variants/${id}/movements?movementType=OTHER`)
      .set('Authorization', 'Bearer ADMIN')
      .expect(400);
  });
});
