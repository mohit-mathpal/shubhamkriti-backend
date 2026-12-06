import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CartService } from '../cart/cart.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import { CheckoutService } from './checkout.service.js';
import { CheckoutPriceAcknowledgementService } from './checkout-price-acknowledgement.service.js';
import {
  CheckoutConfirmationRequestDto,
  CheckoutRequestDto,
} from './dto/checkout-request.dto.js';

const cart = {
  id: randomUUID(),
  publicId: randomUUID(),
  expiresAt: new Date('2026-11-30T00:00:00.000Z'),
  status: 'ACTIVE' as const,
};
const productId = randomUUID();
const variantId = randomUUID();
const itemId = randomUUID();
const reservationExpiry = new Date('2026-11-04T12:15:00.000Z');
const acknowledgementToken = 'A'.repeat(43);
const fixedBreakdown = {
  pricingMode: 'FIXED' as const,
  fixedSellingPrice: '1250.00',
  metalRateId: null,
  metalRateAmount: null,
  metalRateBasisWeight: null,
  metalRateBasisUnit: null,
  metalValue: null,
  makingCharge: null,
  components: [],
};

const pickup = {
  fulfilmentMethod: 'SHOWROOM_PICKUP',
  contact: {
    recipientName: '  Asha Rao  ',
    email: 'ASHA@example.com',
    phone: '+91 98765 43210',
  },
} satisfies CheckoutRequestDto;

const delivery = {
  fulfilmentMethod: 'HOME_DELIVERY',
  contact: pickup.contact,
  deliveryAddress: {
    addressLine1: '12 Market Road',
    locality: 'Indiranagar',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560038',
    countryCode: 'in',
  },
} satisfies CheckoutRequestDto;

const confirmationPickup = {
  ...pickup,
  priceAcknowledgementToken: acknowledgementToken,
} satisfies CheckoutConfirmationRequestDto;

function storedCart(overrides: Record<string, unknown> = {}) {
  return {
    id: cart.id,
    items: [
      {
        id: randomUUID(),
        publicId: itemId,
        quantity: 2,
        variant: {
          id: variantId,
          productId,
          sku: 'RING-18K-01',
          isActive: true,
          netMetalWeight: new Prisma.Decimal('2.5'),
          weightUnit: 'GRAM',
          inventory: { quantityOnHand: 5, quantityReserved: 1 },
          optionSelections: [],
          product: {
            id: productId,
            name: 'Gold Ring',
            slug: 'gold-ring',
            status: 'ACTIVE',
            metalCategory: 'GOLD_18K',
            fulfilmentType: 'READY_TO_SHIP',
            category: { status: 'ACTIVE' },
          },
          ...overrides,
        },
      },
    ],
  };
}

function persistedOrder(
  requestHash: Uint8Array<ArrayBufferLike> = new Uint8Array(32),
) {
  return {
    id: randomUUID(),
    publicId: randomUUID(),
    cartId: cart.id,
    customerId: null,
    status: 'AWAITING_PAYMENT',
    paymentStatus: 'UNPAID',
    fulfilmentMethod: 'SHOWROOM_PICKUP',
    recipientName: 'Asha Rao',
    email: 'asha@example.com',
    phone: '+919876543210',
    addressLine1: null,
    addressLine2: null,
    landmark: null,
    locality: null,
    city: null,
    district: null,
    state: null,
    postalCode: null,
    countryCode: null,
    currencyCode: 'INR',
    subtotal: new Prisma.Decimal('2500.00'),
    total: new Prisma.Decimal('2500.00'),
    idempotencyKey: randomUUID(),
    idempotencyRequestHash: requestHash,
    expiresAt: reservationExpiry,
    reservationExpiresAt: reservationExpiry,
    createdAt: new Date('2026-11-04T12:00:00.000Z'),
    updatedAt: new Date('2026-11-04T12:00:00.000Z'),
    items: [
      {
        id: randomUUID(),
        productName: 'Gold Ring',
        sku: 'RING-18K-01',
        variantDisplay: { options: [] },
        metalCategory: 'GOLD_18K',
        netMetalWeight: new Prisma.Decimal('2.5'),
        weightUnit: 'GRAM',
        fulfilmentType: 'READY_TO_SHIP',
        quantity: 2,
        unitPrice: new Prisma.Decimal('1250.00'),
        lineTotal: new Prisma.Decimal('2500.00'),
        pricingBreakdown: fixedBreakdown,
        reservation: { id: randomUUID() },
      },
    ],
  };
}

function createSubject() {
  const savedOrder = persistedOrder();
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn(async (query: { strings?: string[] }) => {
      const sql = query.strings?.join('') ?? '';
      if (sql.includes('reservationExpiresAtIso')) {
        return [
          {
            expiresAtIso: reservationExpiry.toISOString(),
            reservationExpiresAtIso: reservationExpiry.toISOString(),
            createdAtIso: '2026-11-04T12:00:00.000Z',
          },
        ];
      }
      return sql.includes('to_char')
        ? [{ expiresAtIso: reservationExpiry.toISOString() }]
        : [];
    }),
    cart: { findUnique: vi.fn().mockResolvedValue(storedCart()) },
    order: {
      create: vi.fn().mockResolvedValue(savedOrder),
      findUnique: vi.fn().mockResolvedValue(savedOrder),
      findUniqueOrThrow: vi.fn().mockResolvedValue(savedOrder),
    },
    orderItem: { create: vi.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: vi.fn(async (work: (client: typeof tx) => unknown) =>
      work(tx),
    ),
  } as unknown as PrismaService;
  const carts = {
    getGuestCartForCheckout: vi.fn().mockResolvedValue(cart),
    lockGuestCartForCheckout: vi.fn().mockResolvedValue(cart),
    getCustomerCartForCheckout: vi
      .fn()
      .mockResolvedValue({ ...cart, customerId: 'customer' }),
    lockCustomerCartForCheckout: vi
      .fn()
      .mockResolvedValue({ ...cart, customerId: 'customer' }),
    markCheckedOut: vi.fn().mockResolvedValue(undefined),
  } as unknown as CartService;
  const pricing = {
    calculateVariantPriceInTransaction: vi.fn().mockResolvedValue({
      status: 'AVAILABLE',
      currency: 'INR',
      unitPrice: '1250.00',
      breakdown: fixedBreakdown,
    }),
  } as unknown as PricingService;
  const inventory = {
    reserveInTransaction: vi.fn().mockResolvedValue({
      id: randomUUID(),
      status: 'ACTIVE',
    }),
  } as unknown as InventoryService;
  const acknowledgements = {
    issue: vi.fn().mockResolvedValue({
      token: acknowledgementToken,
      expiresAt: reservationExpiry.toISOString(),
    }),
    matches: vi.fn().mockResolvedValue(true),
  } as unknown as CheckoutPriceAcknowledgementService;
  const config = {
    getOrThrow: vi.fn((key: keyof EnvironmentVariables) => {
      if (key === 'CHECKOUT_RESERVATION_TTL_MINUTES') return 15;
      throw new Error(`Unexpected config key: ${key}`);
    }),
  } as unknown as ConfigService<EnvironmentVariables, true>;
  return {
    service: new CheckoutService(
      prisma,
      carts,
      pricing,
      inventory,
      acknowledgements,
      config,
    ),
    tx,
    carts: carts as any,
    pricing: pricing as any,
    inventory: inventory as any,
    acknowledgements: acknowledgements as any,
  };
}

describe('CheckoutService', () => {
  describe.each([undefined, 'customer'])(
    'public boundary for customer %s',
    (customerId) => {
      it.each(['DRAFT', 'ARCHIVED', 'INACTIVE_VARIANT', 'INACTIVE_CATEGORY'])(
        'redacts %s in preview and rejects confirmation before any write',
        async (status) => {
          const { service, tx, pricing, inventory, carts, acknowledgements } =
            createSubject();
          const stored = storedCart();
          tx.cart.findUnique.mockResolvedValue(stored);
          expect(
            (await service.preview('token', pickup, customerId)).items[0],
          ).toMatchObject({
            product: { name: 'Gold Ring' },
            pricing: { unitPrice: '1250.00' },
            lineTotal: '2500.00',
          });
          const variant = stored.items[0]!.variant;
          if (status === 'INACTIVE_VARIANT') variant.isActive = false;
          else if (status === 'INACTIVE_CATEGORY')
            variant.product.category.status = 'INACTIVE';
          else variant.product.status = status;
          pricing.calculateVariantPriceInTransaction.mockClear();
          const result = await service.preview('token', pickup, customerId);
          expect(result).toMatchObject({
            subtotal: null,
            total: null,
            pricingComplete: false,
            canConfirm: false,
          });
          expect(result.items[0]).toMatchObject({
            itemId,
            variantId,
            quantity: 2,
            product: null,
            variant: null,
            fulfilmentType: null,
            pricing: {
              status: 'UNAVAILABLE',
              currency: 'INR',
              unitPrice: null,
            },
            lineTotal: null,
            availability: {
              status: 'UNAVAILABLE',
              stockCheckApplied: false,
              availableQuantity: null,
            },
          });
          for (const value of [
            'Gold Ring',
            'gold-ring',
            'RING-18K-01',
            '1250.00',
            'breakdown',
            'reason',
            'metalRateId',
            'netMetalWeight',
          ])
            expect(JSON.stringify(result)).not.toContain(value);
          const code =
            status === 'INACTIVE_VARIANT'
              ? 'VARIANT_UNAVAILABLE'
              : 'PRODUCT_UNAVAILABLE';
          await expect(
            service.confirm(
              'token',
              randomUUID(),
              confirmationPickup,
              customerId,
            ),
          ).rejects.toMatchObject({ response: { code } });
          expect(
            pricing.calculateVariantPriceInTransaction,
          ).not.toHaveBeenCalled();
          expect(tx.orderItem.create).not.toHaveBeenCalled();
          expect(tx.$executeRaw).not.toHaveBeenCalled();
          expect(inventory.reserveInTransaction).not.toHaveBeenCalled();
          expect(carts.markCheckedOut).not.toHaveBeenCalled();
          expect(acknowledgements.matches).not.toHaveBeenCalled();
        },
      );

      it('sanitizes active, inspection and nested price-changed responses and preserves stored breakdowns', async () => {
        const { service, pricing, tx, acknowledgements } = createSubject();
        const preview = await service.preview('token', pickup, customerId);
        expect(preview.items[0]!.pricing).toEqual({
          status: 'AVAILABLE',
          currency: 'INR',
          unitPrice: '1250.00',
        });
        acknowledgements.matches.mockResolvedValue(false);
        const changed = await service.confirm(
          'token',
          randomUUID(),
          confirmationPickup,
          customerId,
        );
        expect(changed).toMatchObject({
          code: 'PRICE_CHANGED',
          latestPricing: { subtotal: '2500.00', total: '2500.00' },
        });
        for (const field of [
          'breakdown',
          'pricingBreakdown',
          'reason',
          'metalRateId',
          'components',
          'metadata',
        ])
          expect(JSON.stringify(changed)).not.toContain(field);
        acknowledgements.matches.mockResolvedValue(true);
        const confirmed = await service.confirm(
          'token',
          randomUUID(),
          confirmationPickup,
          customerId,
        );
        expect(confirmed).toMatchObject({
          total: '2500.00',
          items: [{ unitPrice: '1250.00', lineTotal: '2500.00' }],
        });
        expect(confirmed).not.toHaveProperty('items.0.pricingBreakdown');
        expect(tx.orderItem.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ pricingBreakdown: fixedBreakdown }),
          }),
        );
        pricing.calculateVariantPriceInTransaction.mockResolvedValue({
          status: 'INSPECTION_REQUIRED',
          currency: 'INR',
          unitPrice: null,
          breakdown: null,
          reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
          metadata: { debug: true },
        });
        const inspection = await service.preview('token', pickup, customerId);
        expect(inspection.items[0]!.pricing).toEqual({
          status: 'INSPECTION_REQUIRED',
          currency: 'INR',
          unitPrice: null,
          message: 'Price confirmation is required.',
        });
        for (const field of [
          'breakdown',
          'reason',
          'metadata',
          'CURRENT_METAL_RATE_UNAVAILABLE',
        ])
          expect(JSON.stringify(inspection)).not.toContain(field);
      });
    },
  );
  it('previews a normalized, server-priced cart without reserving stock', async () => {
    const { service, inventory, pricing } = createSubject();
    const result = await service.preview('token', pickup);
    expect(result).toMatchObject({
      currency: 'INR',
      subtotal: '2500.00',
      total: '2500.00',
      canConfirm: true,
      contact: {
        recipientName: 'Asha Rao',
        email: 'asha@example.com',
        phone: '+919876543210',
      },
    });
    expect(pricing.calculateVariantPriceInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      variantId,
    );
    expect(inventory.reserveInTransaction).not.toHaveBeenCalled();
  });

  it('rejects an empty cart', async () => {
    const { service, tx } = createSubject();
    tx.cart.findUnique.mockResolvedValue({ id: cart.id, items: [] });
    await expect(service.preview('token', pickup)).rejects.toMatchObject({
      response: { code: 'CART_EMPTY' },
    });
  });

  it('maps invalid, unknown, and expired ownership to CART_NOT_FOUND', async () => {
    const { service, carts } = createSubject();
    carts.getGuestCartForCheckout.mockRejectedValue(
      new NotFoundException('Cart was not found or has expired'),
    );
    await expect(service.preview('bad', pickup)).rejects.toMatchObject({
      response: { code: 'CART_NOT_FOUND' },
    });
  });

  it('returns product and variant blockers', async () => {
    const { service, tx } = createSubject();
    tx.cart.findUnique.mockResolvedValue(
      storedCart({
        isActive: false,
        product: {
          id: productId,
          name: 'Gold Ring',
          slug: 'gold-ring',
          status: 'ARCHIVED',
          metalCategory: 'GOLD_18K',
          fulfilmentType: 'READY_TO_SHIP',
          category: { status: 'ACTIVE' },
        },
      }),
    );
    const result = await service.preview('token', pickup);
    expect(result.canConfirm).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual([
      'PRODUCT_UNAVAILABLE',
      'VARIANT_UNAVAILABLE',
    ]);
  });

  it('does not fabricate totals for inspection-required pricing', async () => {
    const { service, pricing } = createSubject();
    pricing.calculateVariantPriceInTransaction.mockResolvedValue({
      status: 'INSPECTION_REQUIRED',
      currency: 'INR',
      unitPrice: null,
      breakdown: null,
      reason: 'CURRENT_METAL_RATE_UNAVAILABLE',
    });
    const result = await service.preview('token', pickup);
    expect(result).toMatchObject({
      subtotal: null,
      total: null,
      pricingComplete: false,
      canConfirm: false,
    });
    expect(result.errors[0]!.code).toBe('PRICE_REQUIRES_INSPECTION');
  });

  it('reports insufficient stock but bypasses stock for made-to-order', async () => {
    const { service, tx } = createSubject();
    tx.cart.findUnique.mockResolvedValue(
      storedCart({ inventory: { quantityOnHand: 1, quantityReserved: 0 } }),
    );
    expect((await service.preview('token', pickup)).errors[0]!.code).toBe(
      'INSUFFICIENT_STOCK',
    );

    tx.cart.findUnique.mockResolvedValue(
      storedCart({
        inventory: null,
        product: {
          id: productId,
          name: 'Gold Ring',
          slug: 'gold-ring',
          status: 'ACTIVE',
          metalCategory: 'GOLD_18K',
          fulfilmentType: 'MADE_TO_ORDER',
          category: { status: 'ACTIVE' },
        },
      }),
    );
    expect((await service.preview('token', pickup)).canConfirm).toBe(true);
  });

  it('validates contact and fulfilment address rules', async () => {
    const { service } = createSubject();
    await expect(
      service.preview('token', {
        fulfilmentMethod: 'SHOWROOM_PICKUP',
        contact: {
          recipientName: 'Asha Rao',
          email: 'asha@example.com',
          phone: '98765',
        },
      } as CheckoutRequestDto),
    ).rejects.toMatchObject({ response: { code: 'INVALID_CONTACT' } });
    await expect(
      service.preview('token', {
        fulfilmentMethod: 'HOME_DELIVERY',
        contact: pickup.contact,
      } as CheckoutRequestDto),
    ).rejects.toMatchObject({ response: { code: 'INVALID_ADDRESS' } });
    await expect(service.preview('token', delivery)).resolves.toMatchObject({
      deliveryAddress: { countryCode: 'IN' },
    });
  });

  it('creates immutable item snapshots, reservations, and checks out the cart', async () => {
    const { service, tx, inventory, carts } = createSubject();
    const result = await service.confirm(
      'token',
      randomUUID(),
      confirmationPickup,
    );
    expect(result).toMatchObject({
      orderStatus: 'AWAITING_PAYMENT',
      paymentStatus: 'UNPAID',
      subtotal: '2500.00',
    });
    expect(tx.$executeRaw).toHaveBeenCalled();
    expect(tx.orderItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        productName: 'Gold Ring',
        sku: 'RING-18K-01',
        quantity: 2,
        lineTotal: new Prisma.Decimal('2500.00'),
        pricingBreakdown: fixedBreakdown,
      }),
    });
    expect(inventory.reserveInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        variantId,
        quantity: 2,
        referenceType: 'ORDER',
      }),
    );
    expect(carts.markCheckedOut).toHaveBeenCalledWith(tx, cart.id);
  });

  it('returns fresh authoritative pricing without writes when acknowledgement changed', async () => {
    const { service, acknowledgements, tx, inventory, carts } = createSubject();
    acknowledgements.matches.mockResolvedValue(false);
    acknowledgements.issue.mockResolvedValue({
      token: 'B'.repeat(43),
      expiresAt: reservationExpiry.toISOString(),
    });

    await expect(
      service.confirm('token', randomUUID(), confirmationPickup),
    ).resolves.toMatchObject({
      code: 'PRICE_CHANGED',
      latestPricing: {
        subtotal: '2500.00',
        priceAcknowledgement: { token: 'B'.repeat(43) },
      },
    });
    expect(tx.orderItem.create).not.toHaveBeenCalled();
    expect(inventory.reserveInTransaction).not.toHaveBeenCalled();
    expect(carts.markCheckedOut).not.toHaveBeenCalled();
  });

  it('leaves the cart transition untouched when reservation fails', async () => {
    const { service, inventory, carts } = createSubject();
    inventory.reserveInTransaction.mockRejectedValue(
      new ConflictException('Insufficient available inventory'),
    );
    await expect(
      service.confirm('token', randomUUID(), confirmationPickup),
    ).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_STOCK' } });
    expect(carts.markCheckedOut).not.toHaveBeenCalled();
  });

  it('returns the original order for an idempotent retry', async () => {
    const { service, carts, tx } = createSubject();
    const key = randomUUID();
    carts.lockGuestCartForCheckout.mockResolvedValue({
      ...cart,
      status: 'CHECKED_OUT',
    });
    const normalizedHash = createHashForPickup();
    const existing = persistedOrder(normalizedHash);
    existing.idempotencyKey = key;
    tx.order.findUnique.mockResolvedValue(existing);
    tx.order.findUniqueOrThrow.mockResolvedValue(existing);
    await expect(
      service.confirm('token', key, confirmationPickup),
    ).resolves.toMatchObject({
      orderId: existing.publicId,
    });
    expect(tx.order.create).not.toHaveBeenCalled();
  });

  it('rejects the same idempotency key with materially different details', async () => {
    const { service, carts, tx } = createSubject();
    const key = randomUUID();
    carts.lockGuestCartForCheckout.mockResolvedValue({
      ...cart,
      status: 'CHECKED_OUT',
    });
    const existing = persistedOrder(new Uint8Array(32));
    existing.idempotencyKey = key;
    tx.order.findUnique.mockResolvedValue(existing);
    await expect(
      service.confirm('token', key, confirmationPickup),
    ).rejects.toMatchObject({
      response: { code: 'IDEMPOTENCY_CONFLICT' },
    });
  });

  it('requires a UUIDv4 idempotency key', async () => {
    const { service } = createSubject();
    await expect(
      service.confirm('token', 'not-random', confirmationPickup),
    ).rejects.toMatchObject({ response: { code: 'INVALID_IDEMPOTENCY_KEY' } });
  });
});

function createHashForPickup(): Uint8Array {
  return createHash('sha256')
    .update(
      JSON.stringify({
        fulfilmentMethod: 'SHOWROOM_PICKUP',
        contact: {
          recipientName: 'Asha Rao',
          email: 'asha@example.com',
          phone: '+919876543210',
        },
        deliveryAddress: null,
      }),
      'utf8',
    )
    .digest();
}
