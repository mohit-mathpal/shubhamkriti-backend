import {
  ConflictException,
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
import { MetalRatesController } from '../src/features/metal-rates/metal-rates.controller.js';
import { MetalRatesService } from '../src/features/metal-rates/metal-rates.service.js';

const base = '/api/v1/admin/metal-rates';
const id = '10000000-0000-4000-8000-000000000001';
const valid = {
  metalCategory: 'SILVER',
  rateAmount: '95000.123456',
  basisWeight: '1',
  basisUnit: 'KILOGRAM',
  effectiveAt: '2026-11-05T10:00:00Z',
};

describe('Admin metal rate API boundary', () => {
  let app: INestApplication;
  const service = {
    create: vi.fn().mockResolvedValue({ id, ...valid }),
    list: vi.fn().mockResolvedValue({
      items: [{ id, ...valid }],
      total: 1,
      page: 1,
      limit: 20,
    }),
    current: vi.fn().mockResolvedValue({ asOf: valid.effectiveAt, items: [] }),
    get: vi.fn().mockResolvedValue({ id, ...valid }),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [MetalRatesController],
      providers: [
        AdminAuthGuard,
        PermissionGuard,
        { provide: MetalRatesService, useValue: service },
        {
          provide: AccessGuardService,
          useValue: {
            authenticate(req: { headers: { authorization?: string } }) {
              const bearer = req.headers.authorization;
              if (!bearer || bearer === 'Bearer invalid')
                throw new UnauthorizedException();
              return {
                subjectId: id,
                subjectType: 'ADMIN',
                sessionId: id,
                permissions: new Set(
                  bearer === 'Bearer manager'
                    ? ['pricing.read', 'pricing.metal_rates.manage']
                    : bearer === 'Bearer reader'
                      ? ['pricing.read']
                      : ['inventory.read'],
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

  it('documents the four operations, authentication and response schemas', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth().build(),
    );
    expect(
      Object.keys(document.paths).filter((path) => path.startsWith(base)),
    ).toHaveLength(3);
    expect(document.paths[base]?.post?.responses['201']).toBeDefined();
    expect(
      document.paths[`${base}/current`]?.get?.responses['200'],
    ).toBeDefined();
    expect(
      document.components?.schemas?.['CurrentMetalRatesResponseDto'],
    ).toBeDefined();
    expect(document.paths[base]?.post?.security).toEqual([{ bearer: [] }]);
  });

  it.each(['', 'invalid'])(
    'rejects missing or invalid authentication (%s)',
    async (token) => {
      const call = request(app.getHttpServer()).post(base);
      if (token) call.set('Authorization', `Bearer ${token}`);
      await call.send(valid).expect(401);
      expect(service.create).not.toHaveBeenCalled();
    },
  );
  it.each(['reader', 'inventory'])(
    'rejects creation without manage permission (%s)',
    async (token) => {
      await request(app.getHttpServer())
        .post(base)
        .set('Authorization', `Bearer ${token}`)
        .send(valid)
        .expect(403);
      expect(service.create).not.toHaveBeenCalled();
    },
  );
  it.each(['', '/current', `/${id}`])(
    'requires authentication and read permission for GET %s',
    async (path) => {
      await request(app.getHttpServer())
        .get(base + path)
        .expect(401);
      await request(app.getHttpServer())
        .get(base + path)
        .set('Authorization', 'Bearer inventory')
        .expect(403);
    },
  );
  it('creates a rate and forwards the authenticated identity and request context', async () => {
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', 'Bearer manager')
      .set('User-Agent', 'metal-rate-test')
      .send(valid)
      .expect(201, { id, ...valid });
    expect(service.create).toHaveBeenCalledWith(
      expect.objectContaining(valid),
      expect.objectContaining({ subjectId: id, sessionId: id }),
      expect.objectContaining({ userAgent: 'metal-rate-test' }),
    );
  });
  it.each([
    { rateAmount: 100 },
    { rateAmount: '0' },
    { basisWeight: '-1' },
    { metalCategory: 'GOLD_14K' },
    { basisUnit: 'OUNCE' },
    { effectiveAt: 'tomorrow' },
    { id },
    { purity: '925' },
    { effectiveTo: valid.effectiveAt },
    { recordedByStaffId: id },
  ])('rejects invalid or extra creation fields %j', async (override) => {
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', 'Bearer manager')
      .send({ ...valid, ...override })
      .expect(400);
    expect(service.create).not.toHaveBeenCalled();
  });
  it('returns history and forwards validated filters and pagination', async () => {
    await request(app.getHttpServer())
      .get(base)
      .query({
        metalCategory: 'SILVER',
        basisUnit: 'KILOGRAM',
        page: 2,
        limit: 10,
      })
      .set('Authorization', 'Bearer reader')
      .expect(200);
    expect(service.list).toHaveBeenCalledWith(
      expect.objectContaining({
        metalCategory: 'SILVER',
        basisUnit: 'KILOGRAM',
        page: 2,
        limit: 10,
      }),
    );
  });
  it('routes current before the UUID route', async () => {
    await request(app.getHttpServer())
      .get(`${base}/current`)
      .set('Authorization', 'Bearer reader')
      .expect(200);
    expect(service.current).toHaveBeenCalledOnce();
    expect(service.get).not.toHaveBeenCalled();
  });
  it('returns details for a UUID and 404 for a missing record', async () => {
    await request(app.getHttpServer())
      .get(`${base}/${id}`)
      .set('Authorization', 'Bearer reader')
      .expect(200, { id, ...valid });
    service.get.mockRejectedValueOnce(
      new NotFoundException('Metal rate not found'),
    );
    await request(app.getHttpServer())
      .get(`${base}/${id}`)
      .set('Authorization', 'Bearer reader')
      .expect(404);
  });
  it('rejects invalid UUIDs before calling the service', async () => {
    await request(app.getHttpServer())
      .get(`${base}/invalid`)
      .set('Authorization', 'Bearer reader')
      .expect(400);
    expect(service.get).not.toHaveBeenCalled();
  });
  it.each([
    { limit: 101 },
    { page: 0 },
    { effectiveAtFrom: 'bad' },
    {
      effectiveAtFrom: '2027-01-01T00:00:00Z',
      effectiveAtTo: '2026-01-01T00:00:00Z',
    },
    { arbitrary: 'field' },
  ])('rejects invalid history queries %j', async (query) => {
    await request(app.getHttpServer())
      .get(base)
      .query(query)
      .set('Authorization', 'Bearer reader')
      .expect(400);
    expect(service.list).not.toHaveBeenCalled();
  });
  it('returns a business conflict without exposing internal errors', async () => {
    service.create.mockRejectedValueOnce(
      new ConflictException('A rate already exists'),
    );
    await request(app.getHttpServer())
      .post(base)
      .set('Authorization', 'Bearer manager')
      .send(valid)
      .expect(409);
  });
  it.each(['patch', 'put', 'delete'] as const)(
    'does not expose a destructive %s operation',
    async (method) => {
      await request(app.getHttpServer())
        [method](`${base}/${id}`)
        .set('Authorization', 'Bearer manager')
        .send(valid)
        .expect(404);
    },
  );
  it('does not expose a storefront route', async () => {
    await request(app.getHttpServer()).get('/api/v1/metal-rates').expect(404);
  });
});
