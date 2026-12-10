import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { configureApplication } from './../src/app.setup.js';
import { CommerceNotificationWorker } from '../src/features/payments/commerce-notification.worker.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

describe('Application (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.RAZORPAY_MODE = 'test';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
    process.env.RAZORPAY_KEY_SECRET = 'fixture-secret';
    process.env.PORT = '4000';
    process.env.DATABASE_URL =
      'postgresql://test_user:test_password@pooler.example.com/test_database?sslmode=require';
    vi.stubEnv('CORS_ORIGINS', '');
    vi.stubEnv('OTP_DELIVERY_ADAPTER', 'disabled');
    vi.stubEnv('PASSWORD_RESET_DELIVERY_ADAPTER', 'disabled');
    process.env.INVENTORY_RESERVATION_EXPIRY_ENABLED = 'false';
    process.env.ORDER_EXPIRY_ENABLED = 'false';
    process.env.CART_CLEANUP_ENABLED = 'false';
    const { AppModule } = await import('./../src/app.module.js');

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        onModuleInit: vi.fn(),
        onModuleDestroy: vi.fn(),
      })
      .compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApplication(app);
    await app.init();
  });

  it('GET /api/v1/health returns application health', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      application: 'Shubhamkriti Jewels API',
      environment: 'test',
    });
    expect(new Date(response.body.timestamp).toISOString()).toBe(
      response.body.timestamp,
    );
  });

  it('GET /api/v1/openapi.json exposes the actual health route', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/openapi.json')
      .expect(200);

    expect(response.body.info.title).toBe('Shubhamkriti Jewels API');
    expect(response.body.paths).toHaveProperty('/api/v1/health');
    for (const path of [
      '/api/v1/admin/auth/login',
      '/api/v1/admin/auth/refresh',
      '/api/v1/admin/auth/logout',
      '/api/v1/admin/auth/logout-all',
      '/api/v1/admin/auth/change-password',
      '/api/v1/admin/auth/forgot-password',
      '/api/v1/admin/auth/reset-password',
      '/api/v1/admin/auth/me',
      '/api/v1/admin/auth/sessions',
      '/api/v1/admin/auth/sessions/{sessionId}',
      '/api/v1/customer/auth/request-otp',
      '/api/v1/customer/auth/verify-otp',
      '/api/v1/customer/auth/register',
      '/api/v1/customer/auth/refresh',
      '/api/v1/customer/auth/logout',
      '/api/v1/customer/auth/logout-all',
      '/api/v1/customer/auth/me',
      '/api/v1/customer/auth/sessions',
      '/api/v1/customer/auth/sessions/{sessionId}',
      '/api/v1/admin/users',
      '/api/v1/admin/users/{id}',
      '/api/v1/admin/users/{id}/status',
      '/api/v1/admin/users/{id}/roles',
      '/api/v1/admin/roles',
      '/api/v1/admin/permissions',
      '/api/v1/customer/cart',
      '/api/v1/customer/checkout/preview',
      '/api/v1/customer/checkout/confirm',
    ]) {
      expect(response.body.paths).toHaveProperty(path);
    }
  });

  it('serves requests without granting cross-origin browser access by default', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('Origin', 'https://shop.example.com')
      .expect(200);

    expect(response.headers).not.toHaveProperty('access-control-allow-origin');
  });

  it('rejects phone OTP requests and verification when delivery is disabled', async () => {
    const input = { phoneNumber: '+15551234567', purpose: 'LOGIN' };
    await request(app.getHttpServer())
      .post('/api/v1/customer/auth/request-otp')
      .send(input)
      .expect(503);
    await request(app.getHttpServer())
      .post('/api/v1/customer/auth/verify-otp')
      .send({ ...input, otp: '123456' })
      .expect(503);
  });

  it('pauses recovery requests and queued commerce email when delivery is disabled', async () => {
    for (const domain of ['admin', 'customer']) {
      await request(app.getHttpServer())
        .post(`/api/v1/${domain}/auth/forgot-password`)
        .send({ email: 'fixture@example.com' })
        .expect(503);
    }
    await expect(
      app.get(CommerceNotificationWorker).deliverOne(),
    ).resolves.toBe(false);
  });

  it('rejects unauthenticated requests to both identity domains', async () => {
    await request(app.getHttpServer()).get('/api/v1/admin/auth/me').expect(401);
    await request(app.getHttpServer())
      .get('/api/v1/customer/auth/me')
      .expect(401);
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
