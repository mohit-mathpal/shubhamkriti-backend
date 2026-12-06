import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PublicCatalogueController } from '../src/features/catalogue/public-catalogue.controller.js';
import { PublicCatalogueService } from '../src/features/catalogue/public-catalogue.service.js';

describe('Public catalogue HTTP validation', () => {
  let app: INestApplication;
  const service = {
    list: vi.fn(async () => ({ items: [], total: 0, page: 1, limit: 20 })),
    detail: vi.fn(async () => ({ slug: 'ring' })),
    categories: vi.fn(async () => []),
    jewelleryGroups: vi.fn(async () => []),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PublicCatalogueController],
      providers: [{ provide: PublicCatalogueService, useValue: service }],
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
  it('allows anonymous discovery with bounded default pagination', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/catalogue/products')
      .expect(200);
    expect(service.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, limit: 20, sort: 'newest' }),
    );
  });
  it('allows anonymous detail/categories and prevents cache reuse of live prices', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/catalogue/products/ring')
      .expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    await request(app.getHttpServer())
      .get('/api/v1/catalogue/categories')
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/catalogue/jewellery-groups')
      .expect(200);
  });
  it.each([
    'page=0',
    'limit=101',
    'page=1.5',
    'categoryId=no',
    'metalCategory=PLATINUM',
    'metalFamily=PLATINUM',
    'jewelleryGroupId=no',
    'fulfilmentType=NEXT_DAY',
    'sort=price',
    'status=DRAFT',
    'pricing=true',
  ])('rejects invalid or staff-only query %s', async (query) => {
    const calls = service.list.mock.calls.length;
    await request(app.getHttpServer())
      .get(`/api/v1/catalogue/products?${query}`)
      .expect(400);
    expect(service.list.mock.calls.length).toBe(calls);
  });
  it('passes validated search/filter/sort values to the existing catalogue boundary', async () => {
    await request(app.getHttpServer())
      .get(
        '/api/v1/catalogue/products?page=2&limit=5&metalCategory=SILVER&search=ring&sort=name_desc',
      )
      .expect(200);
    expect(service.list).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 2,
        limit: 5,
        metalCategory: 'SILVER',
        search: 'ring',
        sort: 'name_desc',
      }),
    );
  });
});
