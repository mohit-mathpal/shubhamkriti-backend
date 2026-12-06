import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PaymentsModule } from '../src/features/payments/payments.module.js';
import { RazorpayService } from '../src/features/payments/razorpay.service.js';
import { PaymentsService } from '../src/features/payments/payments.service.js';
import { CommerceNotificationWorker } from '../src/features/payments/commerce-notification.worker.js';
import { CartService } from '../src/features/cart/cart.service.js';
import { CartTokenService } from '../src/features/cart/cart-token.service.js';
import { CheckoutService } from '../src/features/checkout/checkout.service.js';
import { CheckoutPriceAcknowledgementService } from '../src/features/checkout/checkout-price-acknowledgement.service.js';
import { InventoryService } from '../src/features/inventory/inventory.service.js';
import { PricingService } from '../src/features/pricing/pricing.service.js';
import { AccessGuardService } from '../src/features/auth/auth.guards.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { EnvironmentVariables } from '../src/config/environment.validation.js';
import {
  catalogueAuthorizationFixture,
  authorizationConfig,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';
import { TestRazorpay } from './helpers/payment-provider.js';

describe('Wave 2 real PostgreSQL paid commerce; mocked Razorpay transport', () => {
  let f: CatalogueAuthorizationFixture;
  let app: INestApplication;
  let service: PaymentsService;
  let inventory: InventoryService;
  let checkout: CheckoutService;
  let cart: CartService;
  let product: Awaited<ReturnType<CatalogueAuthorizationFixture['product']>>;
  const provider = new TestRazorpay();
  const staff = () => ({ adminId: f.users['ADMIN']!.user.id });
  async function place() {
    const guest = await cart.createGuestCart();
    await cart.addItem(guest.guestToken, product.variants[0]!.id, 1);
    const input = {
      fulfilmentMethod: 'SHOWROOM_PICKUP' as const,
      contact: {
        recipientName: 'Payment customer',
        phone: '+919876543210',
        email: 'payment@example.test',
      },
    };
    const preview = await checkout.preview(guest.guestToken, input);
    const order = await checkout.confirm(guest.guestToken, randomUUID(), {
      ...input,
      priceAcknowledgementToken: preview.priceAcknowledgement.token,
    });
    if ('code' in order) throw Error('Price fixture changed');
    const actor = { guestToken: guest.guestToken };
    return { order, actor, path: `/orders/${order.orderId}/payments`, guest };
  }
  async function captured() {
    const f = await place();
    const intent = await service.initiate(
      f.order.orderId,
      randomUUID(),
      f.actor,
    );
    const payment = provider.add(intent.providerOrderId);
    await service.verify(
      f.order.orderId,
      provider.response(intent, payment),
      f.actor,
    );
    return { ...f, intent, payment };
  }
  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
    const prisma = f.prisma as unknown as PrismaService;
    inventory = new InventoryService(prisma);
    const config = new ConfigService({
      ...authorizationConfig,
      CART_TTL_DAYS: 30,
      CART_MAX_ITEM_QUANTITY: 10,
      CHECKOUT_RESERVATION_TTL_MINUTES: 15,
      CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: 15,
    }) as ConfigService<EnvironmentVariables, true>;
    const pricing = new PricingService(prisma);
    cart = new CartService(prisma, pricing, new CartTokenService(), config);
    checkout = new CheckoutService(
      prisma,
      cart,
      pricing,
      inventory,
      new CheckoutPriceAcknowledgementService(config),
      config,
    );
    const module = await Test.createTestingModule({
      imports: [
        ScheduleModule.forRoot(),
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          ignoreEnvVars: true,
          load: [
            () => ({
              ...authorizationConfig,
              NODE_ENV: 'test',
              INVENTORY_RESERVATION_EXPIRY_ENABLED: false,
              CART_CLEANUP_ENABLED: false,
              ORDER_EXPIRY_ENABLED: false,
              DELIVERY_TIMEOUT_MS: 5000,
            }),
          ],
        }),
        PaymentsModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(AccessGuardService)
      .useValue(f.access)
      .overrideProvider(RazorpayService)
      .useValue(provider)
      .compile();
    app = module.createNestApplication();
    app.useLogger(false);
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        transformOptions: { enableImplicitConversion: true },
      }),
    );
    await app.init();
    service = module.get(PaymentsService);
    product = await f.catalogue.createProduct(
      {
        ...f.input(),
        status: 'ACTIVE',
        initialVariant: {
          ...f.input().initialVariant,
          pricing: { pricingMode: 'FIXED', fixedSellingPrice: '25000' },
        },
      },
      f.users['ADMIN']!.principal,
    );
    await inventory.stockIn(product.variants[0]!.id, 100);
  });
  afterAll(async () => {
    await app?.close();
    await f?.close();
  });
  it('J1 captures full amount, consumes inventory and queues/delivers once despite concurrent duplicate verification', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    expect(intent.amountPaise).toBe(2500000);
    const payment = provider.add(intent.providerOrderId);
    const body = provider.response(intent, payment);
    const before = await f.prisma.inventory.findUniqueOrThrow({
      where: { variantId: product.variants[0]!.id },
    });
    const results = await Promise.all([
      service.verify(c.order.orderId, body, c.actor),
      service.verify(c.order.orderId, body, c.actor),
    ]);
    expect(results.every((r) => r.paymentStatus === 'PAID')).toBe(true);
    const after = await f.prisma.inventory.findUniqueOrThrow({
      where: { variantId: product.variants[0]!.id },
    });
    expect(after.quantityOnHand).toBe(before.quantityOnHand - 1);
    expect(
      await f.prisma.commerceNotification.count({
        where: {
          orderId: (
            await f.prisma.order.findUniqueOrThrow({
              where: { publicId: c.order.orderId },
            })
          ).id,
        },
      }),
    ).toBe(1);
    const worker = app.get(CommerceNotificationWorker);
    await worker.deliverOne();
    expect(
      await f.prisma.commerceNotification.count({
        where: { status: 'DEVELOPMENT_ACCEPTED' },
      }),
    ).toBe(1);
    expect(results[0]!.attempts).toHaveLength(1);
  });
  it('J2 preserves failed attempt and safely retries within the same provider and commercial order', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    provider.add(intent.providerOrderId, 'failed');
    const failed = await service.refresh(c.order.orderId, c.actor);
    expect(failed.paymentStatus).toBe('UNPAID');
    expect(failed.attempts[0]!.status).toBe('FAILED');
    const retry = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    expect(retry.providerOrderId).toBe(intent.providerOrderId);
    expect(retry.attemptId).not.toBe(intent.attemptId);
    provider.add(intent.providerOrderId);
    const result = await service.refresh(c.order.orderId, c.actor);
    expect(result.paymentStatus).toBe('PAID');
    expect(result.attempts).toHaveLength(2);
  });
  it('J3 browser-close recovery fetches provider capture without callback or signature', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    provider.add(intent.providerOrderId);
    expect(
      (await service.refresh(c.order.orderId, c.actor)).paymentStatus,
    ).toBe('PAID');
    expect(
      (await service.refresh(c.order.orderId, c.actor)).attempts,
    ).toHaveLength(1);
  });
  it('J4 network uncertainty preserves state and recovers without another charge', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    provider.add(intent.providerOrderId);
    provider.networkFailure = true;
    await expect(service.refresh(c.order.orderId, c.actor)).rejects.toThrow();
    expect(
      (await service.summary(c.order.orderId, c.actor)).paymentStatus,
    ).toBe('UNPAID');
    provider.networkFailure = false;
    expect(
      (await service.refresh(c.order.orderId, c.actor)).paymentStatus,
    ).toBe('PAID');
  });
  it('J5 partial refund pending then processed preserves paid status and commercial lifecycle', async () => {
    const c = await captured();
    const before = await service.summary(c.order.orderId, c.actor);
    const refund = await service.refund(
      c.order.orderId,
      c.intent.attemptId,
      {
        amountPaise: 500000,
        reason: 'Partial return',
        idempotencyKey: randomUUID(),
      },
      staff(),
    );
    expect(refund.status).toBe('PENDING');
    expect(
      (await service.summary(c.order.orderId, c.actor)).refundablePaise,
    ).toBe(2000000);
    [...provider.refunds.values()].find(
      (r) => r.id === refund.providerRefundId,
    )!.status = 'processed';
    await service.refreshRefund(refund.id, staff());
    const after = await service.summary(c.order.orderId, c.actor);
    expect(after.refundedPaise).toBe(500000);
    expect(after.paymentStatus).toBe('PAID');
    expect(after.commercialStatus).toBe(before.commercialStatus);
    expect(after.canPay).toBe(false);
  });
  it('J6 full refund remains independent of order cancellation and cannot reopen collection', async () => {
    const c = await captured();
    provider.refundState = 'processed';
    await service.refund(
      c.order.orderId,
      c.intent.attemptId,
      {
        amountPaise: 2500000,
        reason: 'Full return',
        idempotencyKey: randomUUID(),
      },
      staff(),
    );
    provider.refundState = 'pending';
    const result = await service.summary(c.order.orderId, c.actor);
    expect(result.refundStatus).toBe('FULL');
    expect(result.paymentStatus).toBe('PAID');
    expect(result.commercialStatus).toBe('CONFIRMED');
    expect(result.canPay).toBe(false);
    await expect(
      service.initiate(c.order.orderId, randomUUID(), c.actor),
    ).rejects.toThrow();
  });
  it('J7 refund limit, concurrent reservations, RBAC, audit and guest/customer ownership', async () => {
    const c = await captured();
    await service.refund(
      c.order.orderId,
      c.intent.attemptId,
      { amountPaise: 2000000, reason: 'Return', idempotencyKey: randomUUID() },
      staff(),
    );
    await request(app.getHttpServer())
      .post(
        `/admin/orders/${c.order.orderId}/payments/${c.intent.attemptId}/refunds`,
      )
      .set('Authorization', `Bearer ${f.users['ADMIN']!.token}`)
      .send({
        amountPaise: 600000,
        reason: 'Excess',
        idempotencyKey: randomUUID(),
      })
      .expect(409);
    await request(app.getHttpServer())
      .post(
        `/admin/orders/${c.order.orderId}/payments/${c.intent.attemptId}/refunds`,
      )
      .set('Authorization', `Bearer ${f.users['NONE']!.token}`)
      .send({
        amountPaise: 100,
        reason: 'Return',
        idempotencyKey: randomUUID(),
      })
      .expect(403);
    await request(app.getHttpServer())
      .get(c.path)
      .set('X-Cart-Token', (await cart.createGuestCart()).guestToken)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/customer/orders/${c.order.orderId}/payments`)
      .expect(401);
    const c2 = await captured();
    const outcomes = await Promise.allSettled(
      [1, 2].map(() =>
        service.refund(
          c2.order.orderId,
          c2.intent.attemptId,
          {
            amountPaise: 2000000,
            reason: 'Concurrent',
            idempotencyKey: randomUUID(),
          },
          staff(),
        ),
      ),
    );
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    expect(
      await f.prisma.authAuditEvent.count({
        where: {
          eventType: 'REFUND_REQUESTED',
          actorAdminUserId: staff().adminId,
        },
      }),
    ).toBeGreaterThan(0);
  });
  it('J8 rejects advance/percentage/partial/balance DTOs and never sums partial captures', async () => {
    const c = await place();
    for (const data of [
      { amountPaise: 500000 },
      { advance: 500000 },
      { percentage: 20 },
      { partialPayment: 500000 },
      { balancePayment: true },
    ])
      await request(app.getHttpServer())
        .post(c.path + '/initiate')
        .set('X-Cart-Token', c.guest.guestToken)
        .send({ idempotencyKey: randomUUID(), ...data })
        .expect(400);
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    provider.add(intent.providerOrderId, 'captured', 500000);
    provider.add(intent.providerOrderId, 'captured', 2000000);
    const result = await service.refresh(c.order.orderId, c.actor);
    expect(result.paymentStatus).toBe('UNPAID');
    expect(result.attempts).toHaveLength(2);
    expect(result.canPay).toBe(false);
  });
  it('J9 refund after an independent commercial transition never changes inventory or order status', async () => {
    const c = await captured();
    await f.prisma.order.update({
      where: { publicId: c.order.orderId },
      data: { status: 'CANCELLED' },
    });
    const before = await f.prisma.inventory.findUniqueOrThrow({
      where: { variantId: product.variants[0]!.id },
    });
    provider.refundState = 'processed';
    await service.refund(
      c.order.orderId,
      c.intent.attemptId,
      {
        amountPaise: 100000,
        reason: 'Independent cancellation',
        idempotencyKey: randomUUID(),
      },
      staff(),
    );
    provider.refundState = 'pending';
    expect(
      (await service.summary(c.order.orderId, c.actor)).commercialStatus,
    ).toBe('CANCELLED');
    expect(
      await f.prisma.inventory.findUniqueOrThrow({
        where: { variantId: product.variants[0]!.id },
      }),
    ).toEqual(before);
  });
  it('J10 preserves capture after cancellation and allows audited review without resurrecting order', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    await f.prisma.order.update({
      where: { publicId: c.order.orderId },
      data: { status: 'CANCELLED' },
    });
    provider.add(intent.providerOrderId);
    const result = await service.refresh(c.order.orderId, staff());
    expect(result.commercialStatus).toBe('CANCELLED');
    expect(result.paymentStatus).toBe('UNPAID');
    expect(result.capturedPaise).toBe(2500000);
    expect(result.exceptions?.[0]?.code).toBe('CAPTURED_NON_PAYABLE_ORDER');
    await service.resolve(
      result.exceptions![0]!.id,
      'Review confirmed; refund to be separately authorised',
      staff(),
    );
    expect(
      (await service.summary(c.order.orderId, staff())).commercialStatus,
    ).toBe('CANCELLED');
  });
  it('recovers lost provider-order creation response by receipt without a second order', async () => {
    const c = await place();
    const calls = provider.createCalls;
    provider.lostCreate = true;
    await expect(
      service.initiate(c.order.orderId, randomUUID(), c.actor),
    ).rejects.toThrow();
    await service.refresh(c.order.orderId, c.actor);
    await service.initiate(c.order.orderId, randomUUID(), c.actor);
    expect(provider.createCalls).toBe(calls + 1);
  });
  it('handles authorized uncaptured, exact capture strategy, currency/signature/substitution attacks', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    provider.add(intent.providerOrderId, 'authorized');
    provider.captureEnabled = false;
    expect(
      (await service.refresh(c.order.orderId, c.actor)).paymentStatus,
    ).toBe('UNPAID');
    provider.captureEnabled = true;
    expect(
      (await service.refresh(c.order.orderId, c.actor)).paymentStatus,
    ).toBe('PAID');
    const other = await place();
    const oi = await service.initiate(
      other.order.orderId,
      randomUUID(),
      other.actor,
    );
    const p = provider.add(oi.providerOrderId);
    p.currency = 'USD';
    expect(
      (await service.refresh(other.order.orderId, other.actor)).paymentStatus,
    ).toBe('UNPAID');
    await expect(
      service.verify(
        c.order.orderId,
        { ...provider.response(intent, p), razorpay_signature: '0'.repeat(64) },
        c.actor,
      ),
    ).rejects.toThrow('signature');
    await expect(
      service.verify(c.order.orderId, provider.response(intent, p), c.actor),
    ).rejects.toThrow('reference');
  });
  it('recovers an uncertain refund idempotently and releases failed provider refunds', async () => {
    const c = await captured();
    const dto = {
      amountPaise: 500000,
      reason: 'Lost response',
      idempotencyKey: randomUUID(),
    };
    provider.lostRefund = true;
    await expect(
      service.refund(c.order.orderId, c.intent.attemptId, dto, staff()),
    ).rejects.toThrow();
    expect(
      (await service.summary(c.order.orderId, c.actor)).reservedRefundPaise,
    ).toBe(500000);
    const recovered = await service.refund(
      c.order.orderId,
      c.intent.attemptId,
      dto,
      staff(),
    );
    expect(
      await f.prisma.paymentRefund.count({
        where: { paymentId: c.intent.attemptId },
      }),
    ).toBe(1);
    [...provider.refunds.values()].find(
      (r) => r.id === recovered.providerRefundId,
    )!.status = 'failed';
    await service.refreshRefund(recovered.id, staff());
    expect(
      (await service.summary(c.order.orderId, c.actor)).refundablePaise,
    ).toBe(2500000);
  });
  it('serializes concurrent initiation to one provider order and active attempt', async () => {
    const c = await place();
    const before = provider.createCalls;
    const outcomes = await Promise.allSettled(
      [1, 2, 3].map(() =>
        service.initiate(c.order.orderId, randomUUID(), c.actor),
      ),
    );
    expect(outcomes.some((o) => o.status === 'fulfilled')).toBe(true);
    expect(provider.createCalls).toBe(before + 1);
    expect(
      (await service.summary(c.order.orderId, c.actor)).attempts,
    ).toHaveLength(1);
  });
  it('strict HTTP refresh accepts empty input and rejects financial fields', async () => {
    const c = await place();
    await request(app.getHttpServer())
      .post(c.path + '/refresh')
      .set('X-Cart-Token', c.guest.guestToken)
      .send({})
      .expect(201);
    await request(app.getHttpServer())
      .post(c.path + '/refresh')
      .set('X-Cart-Token', c.guest.guestToken)
      .send({ amountPaise: 1 })
      .expect(400);
  });
  it('capture facts survive a failed inventory transaction and later refresh settles once', async () => {
    const c = await place();
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    const payment = provider.add(intent.providerOrderId);
    const failure = vi
      .spyOn(app.get(InventoryService), 'consumeReservationInTransaction')
      .mockRejectedValueOnce(new Error('Temporary inventory failure'));
    const first = await service.verify(
      c.order.orderId,
      provider.response(intent, payment),
      c.actor,
    );
    expect(first.paymentStatus).toBe('UNPAID');
    expect(first.capturedPaise).toBe(2500000);
    failure.mockRestore();
    const recovered = await service.refresh(c.order.orderId, c.actor);
    expect(recovered.paymentStatus).toBe('PAID');
    expect(recovered.attempts).toHaveLength(1);
  });
  it('recovers a process failure before provider order creation using the same receipt', async () => {
    const c = await place();
    const creation = vi
      .spyOn(provider, 'createOrder')
      .mockRejectedValueOnce(new Error('Process ended before request'));
    await expect(
      service.initiate(c.order.orderId, randomUUID(), c.actor),
    ).rejects.toThrow();
    creation.mockRestore();
    const order = await f.prisma.order.findUniqueOrThrow({
      where: { publicId: c.order.orderId },
    });
    const po = await f.prisma.paymentOrder.findUniqueOrThrow({
      where: { orderId: order.id },
    });
    await f.prisma.paymentOrder.update({
      where: { id: po.id },
      data: { updatedAt: new Date(Date.now() - 31000) },
    });
    await service.refresh(c.order.orderId, c.actor);
    const intent = await service.initiate(
      c.order.orderId,
      randomUUID(),
      c.actor,
    );
    expect(provider.orders.get(intent.providerOrderId)!.receipt).toBe(po.id);
    expect(
      (await service.summary(c.order.orderId, c.actor)).attempts,
    ).toHaveLength(1);
  });
  it('records a definitive provider refund rejection without leaving a reserved amount', async () => {
    const c = await captured();
    const { ProviderRejected } =
      await import('../src/features/payments/razorpay.service.js');
    const rejection = vi
      .spyOn(provider, 'refund')
      .mockRejectedValueOnce(new ProviderRejected());
    const result = await service.refund(
      c.order.orderId,
      c.intent.attemptId,
      {
        amountPaise: 500000,
        reason: 'Provider rejection',
        idempotencyKey: randomUUID(),
      },
      staff(),
    );
    rejection.mockRestore();
    expect(result.status).toBe('REJECTED');
    expect(
      (await service.summary(c.order.orderId, c.actor)).refundablePaise,
    ).toBe(2500000);
  });
  it('does not settle unknown states or a captured status with captured=false', async () => {
    for (const status of ['mystery', 'captured']) {
      const c = await place();
      const intent = await service.initiate(
        c.order.orderId,
        randomUUID(),
        c.actor,
      );
      const payment = provider.add(intent.providerOrderId, status);
      payment.captured = false;
      expect(
        (await service.refresh(c.order.orderId, c.actor)).paymentStatus,
      ).toBe('UNPAID');
    }
  });
  it('processes a partial refund then the full remaining amount on the same payment', async () => {
    const c = await captured(); provider.refundState = 'processed';
    try {
      await service.refund(c.order.orderId, c.intent.attemptId, { amountPaise: 500000, reason: 'First partial', idempotencyKey: randomUUID() }, staff());
      await service.refund(c.order.orderId, c.intent.attemptId, { amountPaise: 2000000, reason: 'Full remaining', idempotencyKey: randomUUID() }, staff());
      const result = await service.summary(c.order.orderId, c.actor);
      expect(result.refundedPaise).toBe(2500000); expect(result.refundStatus).toBe('FULL'); expect(result.paymentStatus).toBe('PAID');
    } finally { provider.refundState = 'pending'; }
  });

});
