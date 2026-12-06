import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { configureApplication } from '../src/app.setup.js';
import { CheckoutController } from '../src/features/checkout/checkout.controller.js';
import { CheckoutException } from '../src/features/checkout/checkout.errors.js';
import {
  CheckoutService,
  type CheckoutPreviewResponse,
  type OrderConfirmationResponse,
} from '../src/features/checkout/checkout.service.js';

const token = 'A'.repeat(43);
const key = '4b6f4284-a6cf-4de1-a43f-e731495e3908';
const body = {
  fulfilmentMethod: 'SHOWROOM_PICKUP',
  contact: {
    recipientName: 'Asha Rao',
    email: 'asha@example.com',
    phone: '+919876543210',
  },
};
const priceAcknowledgementToken = 'C'.repeat(43);
const confirmationBody = { ...body, priceAcknowledgementToken };
const preview: CheckoutPreviewResponse = {
  cartId: randomUUID(),
  currency: 'INR',
  fulfilmentMethod: 'SHOWROOM_PICKUP',
  contact: body.contact,
  deliveryAddress: null,
  items: [
    {
      itemId: randomUUID(),
      variantId: randomUUID(),
      product: { name: 'Gold Ring', slug: 'gold-ring' },
      variant: { sku: 'RING-01', options: [] },
      fulfilmentType: 'READY_TO_SHIP',
      quantity: 1,
      pricing: {
        status: 'AVAILABLE',
        currency: 'INR',
        unitPrice: '1250.00',
      },
      lineTotal: '1250.00',
      availability: {
        status: 'AVAILABLE',
        stockCheckApplied: true,
        availableQuantity: 2,
      },
      errors: [],
    },
  ],
  subtotal: '1250.00',
  total: '1250.00',
  pricingComplete: true,
  canConfirm: true,
  errors: [],
  priceAcknowledgement: {
    token: priceAcknowledgementToken,
    expiresAt: '2026-11-04T12:15:00.000Z',
  },
};
const confirmation: OrderConfirmationResponse = {
  orderId: randomUUID(),
  orderStatus: 'AWAITING_PAYMENT',
  paymentStatus: 'UNPAID',
  fulfilmentMethod: 'SHOWROOM_PICKUP',
  contact: body.contact,
  deliveryAddress: null,
  currency: 'INR',
  subtotal: '1250.00',
  total: '1250.00',
  expiresAt: '2026-11-04T12:15:00.000Z',
  reservationExpiresAt: '2026-11-04T12:15:00.000Z',
  createdAt: '2026-11-04T12:00:00.000Z',
  items: [
    {
      productName: 'Gold Ring',
      sku: 'RING-01',
      variant: { options: [] },
      metalCategory: 'GOLD_18K',
      netMetalWeight: '2.500000',
      weightUnit: 'GRAM',
      fulfilmentType: 'READY_TO_SHIP',
      quantity: 1,
      unitPrice: '1250.00',
      lineTotal: '1250.00',
    },
  ],
};

describe('Checkout API (e2e)', () => {
  let app: NestExpressApplication;
  const checkout = {
    preview: vi.fn(),
    confirm: vi.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CheckoutController],
      providers: [
        { provide: CheckoutService, useValue: checkout },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: vi.fn((configKey: string) => {
              if (configKey === 'CORS_ORIGINS') return 'http://localhost:3000';
              if (configKey === 'NODE_ENV') return 'test';
              throw new Error(`Unexpected configuration key ${configKey}`);
            }),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication<NestExpressApplication>();
    configureApplication(app);
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    checkout.preview.mockImplementation((cartToken: string | undefined) => {
      if (!cartToken || cartToken !== token) {
        throw new CheckoutException(
          'CART_NOT_FOUND',
          'Cart was not found or has expired',
          HttpStatus.NOT_FOUND,
        );
      }
      return preview;
    });
    checkout.confirm.mockImplementation(
      (cartToken: string | undefined, idempotencyKey: string | undefined) => {
        if (!cartToken || cartToken !== token) {
          throw new CheckoutException(
            'CART_NOT_FOUND',
            'Cart was not found or has expired',
            HttpStatus.NOT_FOUND,
          );
        }
        if (!idempotencyKey) {
          throw new CheckoutException(
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key must be a client-generated UUIDv4',
            HttpStatus.BAD_REQUEST,
          );
        }
        return confirmation;
      },
    );
  });

  it('returns a server-priced guest checkout preview', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/checkout/preview')
      .set('X-Cart-Token', token)
      .send(body)
      .expect(200)
      .expect('Cache-Control', 'no-store')
      .expect(preview);
    expect(checkout.preview).toHaveBeenCalledWith(token, body);
  });

  it('documents complete preview and confirmation shapes without internal pricing', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    const schemas = document.components!.schemas!;
    expect(schemas.CheckoutPreviewResponseDto).toMatchObject({
      required: expect.arrayContaining([
        'contact',
        'deliveryAddress',
        'fulfilmentMethod',
        'priceAcknowledgement',
        'canConfirm',
      ]),
    });
    expect(schemas.OrderConfirmationResponseDto).toMatchObject({
      required: expect.arrayContaining([
        'orderId',
        'orderStatus',
        'paymentStatus',
        'items',
        'expiresAt',
      ]),
    });
    const publicSchemas = JSON.stringify(schemas);
    for (const field of ['pricingBreakdown', 'metalRateId', 'makingChargeRule'])
      expect(publicSchemas).not.toContain(field);
  });

  it('confirms checkout with both ownership and idempotency headers', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send(confirmationBody)
      .expect(200)
      .expect(confirmation);
    expect(checkout.confirm).toHaveBeenCalledWith(token, key, confirmationBody);
  });

  it.each([
    ['missing', undefined],
    ['invalid', 'B'.repeat(43)],
  ])('does not distinguish %s guest ownership', async (_label, cartToken) => {
    const call = request(app.getHttpServer())
      .post('/api/v1/checkout/preview')
      .send(body);
    if (cartToken) call.set('X-Cart-Token', cartToken);
    const response = await call.expect(404);
    expect(response.body).toEqual({
      code: 'CART_NOT_FOUND',
      message: 'Cart was not found or has expired',
    });
  });

  it('requires an idempotency key on confirmation', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .send(confirmationBody)
      .expect(400);
    expect(response.body.code).toBe('INVALID_IDEMPOTENCY_KEY');
  });

  it('rejects an incomplete delivery address at validation boundary', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/checkout/preview')
      .set('X-Cart-Token', token)
      .send({
        fulfilmentMethod: 'HOME_DELIVERY',
        contact: body.contact,
        deliveryAddress: { addressLine1: '12 Market Road' },
      })
      .expect(400);
    expect(response.body.code).toBe('INVALID_ADDRESS');
    expect(checkout.preview).not.toHaveBeenCalled();
  });

  it('returns a stable contact code for DTO validation failures', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/checkout/preview')
      .set('X-Cart-Token', token)
      .send({
        ...body,
        contact: { ...body.contact, email: 'not-an-email' },
      })
      .expect(HttpStatus.BAD_REQUEST);

    expect(response.body).toEqual({
      code: 'INVALID_CONTACT',
      message: 'Contact details are invalid',
    });
  });

  it.each([
    ['CART_EMPTY', 'Cart must contain at least one item'],
    ['PRODUCT_UNAVAILABLE', 'Product is not available'],
    ['INSUFFICIENT_STOCK', 'Insufficient stock'],
    ['PRICE_REQUIRES_INSPECTION', 'Manual quotation required'],
  ] as const)('returns machine-readable %s failures', async (code, message) => {
    checkout.preview.mockRejectedValueOnce(
      new CheckoutException(code, message, HttpStatus.CONFLICT),
    );
    const response = await request(app.getHttpServer())
      .post('/api/v1/checkout/preview')
      .set('X-Cart-Token', token)
      .send(body)
      .expect(409);
    expect(response.body).toEqual({ code, message });
  });

  it('returns the same order for a duplicate confirmation', async () => {
    const first = await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send(confirmationBody)
      .expect(200);
    const retry = await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send(confirmationBody)
      .expect(200);
    expect(retry.body.orderId).toBe(first.body.orderId);
  });

  it('returns an idempotency conflict without leaking another order', async () => {
    checkout.confirm.mockRejectedValueOnce(
      new CheckoutException(
        'IDEMPOTENCY_CONFLICT',
        'Idempotency key was already used with different checkout details',
        HttpStatus.CONFLICT,
      ),
    );
    const response = await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send(confirmationBody)
      .expect(409);
    expect(response.body).toEqual({
      code: 'IDEMPOTENCY_CONFLICT',
      message:
        'Idempotency key was already used with different checkout details',
    });
    expect(response.body.orderId).toBeUndefined();
  });

  it('returns structured latest pricing when acknowledgement is stale', async () => {
    checkout.confirm.mockResolvedValueOnce({
      code: 'PRICE_CHANGED',
      message: 'Checkout pricing changed and must be reviewed again',
      latestPricing: preview,
    });
    const response = await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send(confirmationBody)
      .expect(409);
    expect(response.body).toEqual({
      code: 'PRICE_CHANGED',
      message: 'Checkout pricing changed and must be reviewed again',
      latestPricing: preview,
    });
  });

  it('requires a server price acknowledgement on confirmation', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send(body)
      .expect(400);
    expect(checkout.confirm).not.toHaveBeenCalled();
  });

  it('forbids client-provided prices and totals', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/checkout/confirm')
      .set('X-Cart-Token', token)
      .set('Idempotency-Key', key)
      .send({
        ...confirmationBody,
        subtotal: '1.00',
        unitPrice: '1.00',
      })
      .expect(400);
    expect(checkout.confirm).not.toHaveBeenCalled();
  });

  afterAll(async () => {
    await app.close();
  });
});
