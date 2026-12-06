import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import request from 'supertest';
import { configureApplication } from '../src/app.setup.js';
import { cartError } from '../src/features/cart/cart.errors.js';
import { CartController } from '../src/features/cart/cart.controller.js';
import {
  CartService,
  type CartResponse,
} from '../src/features/cart/cart.service.js';

const token = 'A'.repeat(43);
const itemId = '8968fc34-39a1-47b7-8abf-68fd5af35273';
const variantId = '03625027-851c-43cc-9721-f31fb33df929';
const emptyCart: CartResponse = {
  cartId: '53544e6c-f375-416d-9dc4-bd565c7c3713',
  expiresAt: '2026-12-04T00:00:00.000Z',
  currency: 'INR',
  maxItemQuantity: 10,
  items: [],
  subtotal: '0.00',
  pricingComplete: true,
  validForCheckoutHandoff: false,
};
const populatedCart: CartResponse = {
  ...emptyCart,
  items: [
    {
      itemId,
      variantId,
      product: {
        name: 'Ring',
        slug: 'ring',
        metalCategory: 'SILVER',
        primaryImage: null,
      },
      variant: { sku: 'SKU-RING', options: [] },
      fulfilmentType: 'READY_TO_SHIP',
      quantity: 1,
      pricing: {
        status: 'AVAILABLE',
        currency: 'INR',
        unitPrice: '100.00',
      },
      lineTotal: '100.00',
      availability: {
        status: 'AVAILABLE',
        stockCheckApplied: true,
        availableQuantity: 2,
      },
    },
  ],
  subtotal: '100.00',
  validForCheckoutHandoff: true,
};

describe('Cart API (e2e)', () => {
  let app: NestExpressApplication;
  const carts = {
    createGuestCart: vi.fn(),
    getGuestCart: vi.fn(),
    addItem: vi.fn(),
    updateItem: vi.fn(),
    removeItem: vi.fn(),
    clearCart: vi.fn(),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CartController],
      providers: [
        { provide: CartService, useValue: carts },
        {
          provide: ConfigService,
          useValue: {
            getOrThrow: vi.fn((key: string) => {
              if (key === 'CORS_ORIGINS') return 'http://localhost:3000';
              if (key === 'NODE_ENV') return 'test';
              throw new Error(`Unexpected configuration key ${key}`);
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
    carts.createGuestCart.mockResolvedValue({
      guestToken: token,
      cart: emptyCart,
    });
    carts.getGuestCart.mockResolvedValue(populatedCart);
    carts.addItem.mockResolvedValue(populatedCart);
    carts.updateItem.mockResolvedValue(populatedCart);
    carts.removeItem.mockResolvedValue(emptyCart);
    carts.clearCart.mockResolvedValue(emptyCart);
  });

  it('initializes a guest cart', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/carts/guest')
      .expect(201)
      .expect('Cache-Control', 'no-store');
    expect(response.body).toMatchObject({ guestToken: token, cart: emptyCart });
  });

  it('retrieves the current cart using the header token', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/cart')
      .set('X-Cart-Token', token)
      .expect(200)
      .expect(populatedCart);
    expect(carts.getGuestCart).toHaveBeenCalledWith(token);
  });

  it('documents concrete cart, guest creation and error response schemas', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    const schemas = document.components!.schemas!;
    expect(schemas.CartResponseDto).toMatchObject({
      required: expect.arrayContaining([
        'maxItemQuantity',
        'items',
        'expiresAt',
      ]),
      properties: { maxItemQuantity: { type: 'number', minimum: 1 } },
    });
    expect(schemas.CreatedGuestCartResponse).toMatchObject({
      required: ['guestToken', 'cart'],
    });
    expect(schemas.CartErrorResponse).toMatchObject({
      required: expect.arrayContaining(['statusCode', 'message', 'code']),
    });
  });

  it('adds a validated variant and ignores no client price because it is forbidden', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('X-Cart-Token', token)
      .send({ variantId, quantity: 1 })
      .expect(200)
      .expect(populatedCart);
    expect(carts.addItem).toHaveBeenCalledWith(token, variantId, 1);

    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('X-Cart-Token', token)
      .send({ variantId, quantity: 1, unitPrice: '1.00' })
      .expect(400);
  });

  it('updates an item quantity', async () => {
    await request(app.getHttpServer())
      .patch(`/api/v1/cart/items/${itemId}`)
      .set('X-Cart-Token', token)
      .send({ quantity: 2 })
      .expect(200);
    expect(carts.updateItem).toHaveBeenCalledWith(token, itemId, 2);
  });

  it('removes an item', async () => {
    await request(app.getHttpServer())
      .delete(`/api/v1/cart/items/${itemId}`)
      .set('X-Cart-Token', token)
      .expect(200)
      .expect(emptyCart);
  });

  it('clears a cart', async () => {
    await request(app.getHttpServer())
      .delete('/api/v1/cart/items')
      .set('X-Cart-Token', token)
      .expect(200)
      .expect(emptyCart);
  });

  it.each([
    ['CART_NOT_FOUND', 404],
    ['CART_ITEM_NOT_FOUND', 404],
    ['VARIANT_UNAVAILABLE', 404],
    ['INSUFFICIENT_STOCK', 409],
    ['QUANTITY_LIMIT_EXCEEDED', 400],
    ['CART_CONFLICT', 409],
  ] as const)(
    'preserves the existing error envelope and adds %s',
    async (code, statusCode) => {
      carts.addItem.mockRejectedValueOnce(
        cartError(code, 'Existing customer message'),
      );
      const response = await request(app.getHttpServer())
        .post('/api/v1/cart/items')
        .set('X-Cart-Token', token)
        .send({ variantId, quantity: 1 })
        .expect(statusCode);
      expect(response.body).toEqual({
        statusCode,
        error: expect.any(String),
        code,
        message: 'Existing customer message',
      });
    },
  );

  it('codes quantity and unsupported-field validation failures', async () => {
    for (const [body, code] of [
      [{ variantId, quantity: 0 }, 'INVALID_QUANTITY'],
      [{ variantId, quantity: 1, unitPrice: '1.00' }, 'INVALID_REQUEST'],
    ] as const) {
      const response = await request(app.getHttpServer())
        .post('/api/v1/cart/items')
        .set('X-Cart-Token', token)
        .send(body)
        .expect(400);
      expect(response.body).toMatchObject({
        statusCode: 400,
        code,
        message: expect.any(Array),
      });
    }
  });

  it.each(['invalid guest token', 'expired cart'])(
    'returns the same not-found response for %s',
    async () => {
      carts.getGuestCart.mockRejectedValueOnce(
        new NotFoundException('Cart was not found or has expired'),
      );
      const response = await request(app.getHttpServer())
        .get('/api/v1/cart')
        .set('X-Cart-Token', token)
        .expect(404);
      expect(response.body.message).toBe('Cart was not found or has expired');
    },
  );

  it.each([
    { variantId, quantity: 0 },
    { variantId, quantity: -1 },
    { variantId, quantity: 1.5 },
    { variantId: 'not-a-uuid', quantity: 1 },
    { variantId, quantity: 'malformed' },
  ])('rejects invalid add-item input %#', async (body) => {
    await request(app.getHttpServer())
      .post('/api/v1/cart/items')
      .set('X-Cart-Token', token)
      .send(body)
      .expect(400);
    expect(carts.addItem).not.toHaveBeenCalled();
  });

  afterAll(async () => {
    await app.close();
  });
});
