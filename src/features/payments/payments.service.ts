import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  Prisma,
  type PaymentOrder,
  type PaymentAttempt,
  type Order,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CartTokenService } from '../cart/cart-token.service.js';
import { InventoryService } from '../inventory/inventory.service.js';
import {
  RazorpayService,
  ProviderUnavailable,
  ProviderRejected,
  rupeesToPaise,
  type ProviderOrder,
  type ProviderPayment,
  type ProviderRefund,
} from './razorpay.service.js';
import type {
  RefundDto,
  VerifyPaymentDto,
  PaymentQueryDto,
} from './payments.dto.js';

export interface PaymentActor {
  customerId?: string;
  guestToken?: string;
  adminId?: string;
}
type Tx = Prisma.TransactionClient;
const notFound = () => new NotFoundException('Order or payment was not found');
const active = ['CREATED', 'PENDING', 'AUTHORIZED', 'VERIFICATION_REQUIRED'];
export function refundable(
  amount: number,
  refunds: { status: string; amountPaise: number }[],
) {
  return (
    amount -
    refunds
      .filter((r) => !['FAILED', 'REJECTED'].includes(r.status))
      .reduce((sum, r) => sum + r.amountPaise, 0)
  );
}
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: RazorpayService,
    private readonly tokens: CartTokenService,
    private readonly inventory: InventoryService,
  ) {}

  private async owned(
    tx: Tx | PrismaService,
    publicId: string,
    actor: PaymentActor,
  ) {
    const order = await tx.order.findUnique({
      where: { publicId },
      include: {
        cart: { select: { customerId: true, guestTokenHash: true } },
        guestClaim: true,
      },
    });
    if (!order) throw notFound();
    const customer =
      actor.customerId &&
      (order.customerId === actor.customerId ||
        order.guestClaim?.customerId === actor.customerId);
    const guest =
      actor.guestToken &&
      order.cart.customerId === null &&
      order.cart.guestTokenHash &&
      Buffer.from(order.cart.guestTokenHash).equals(
        Buffer.from(this.tokens.hash(actor.guestToken) ?? []),
      );
    if (!actor.adminId && !customer && !guest) throw notFound();
    return order;
  }
  private async lock(tx: Tx, orderId: string) {
    await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${orderId}::uuid FOR UPDATE`;
  }
  private async withOrder<T>(
    publicId: string,
    actor: PaymentActor,
    work: (tx: Tx, order: Order) => Promise<T>,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const owned = await this.owned(tx, publicId, actor);
      await this.lock(tx, owned.id);
      const order = await this.owned(tx, publicId, actor);
      return work(tx, order);
    });
  }
  private payable(order: Order) {
    return (
      order.status === 'AWAITING_PAYMENT' &&
      order.paymentStatus === 'UNPAID' &&
      order.expiresAt > new Date()
    );
  }
  private config(po: PaymentOrder) {
    if (po.keyId !== this.provider.keyId)
      throw new ConflictException(
        'Payment belongs to a different test-key configuration',
      );
  }
  private async audit(
    tx: Tx,
    orderId: string,
    eventType: string,
    actor: PaymentActor,
    metadata?: Prisma.InputJsonValue,
  ) {
    await tx.authAuditEvent.create({
      data: {
        eventType,
        targetType: 'PAYMENT_ORDER',
        targetId: orderId,
        ...(actor.adminId
          ? { actorSubjectType: 'ADMIN', actorAdminUserId: actor.adminId }
          : {}),
        metadata,
      },
    });
  }
  private exception(tx: Tx, po: PaymentOrder, code: string, reference = '') {
    const deduplicationKey = `${po.id}:${code}:${reference}`;
    return tx.paymentException.upsert({
      where: { deduplicationKey },
      create: { paymentOrderId: po.id, code, deduplicationKey },
      update: {
        status: 'OPEN',
        resolvedAt: null,
        resolvedBy: null,
        resolutionReason: null,
      },
    });
  }
  private notify(tx: Tx, orderId: string, kind: string, reference: string) {
    const deduplicationKey = `${kind}:${reference}`;
    return tx.commerceNotification.upsert({
      where: { deduplicationKey },
      create: { orderId, kind, deduplicationKey },
      update: {},
    });
  }
  async summary(publicId: string, actor: PaymentActor) {
    return this.prisma.$transaction(
      async (tx) => {
        const order = await this.owned(tx, publicId, actor);
        const po = await tx.paymentOrder.findUnique({
          where: { orderId: order.id },
          include: {
            attempts: {
              orderBy: { attemptNumber: 'asc' },
              include: { refunds: { orderBy: { createdAt: 'asc' } } },
            },
            exceptions: { where: { status: 'OPEN' } },
          },
        });
        const attempts = po?.attempts ?? [];
        const refunds = attempts.flatMap((p) => p.refunds);
        const capturedPaise = attempts
          .filter((p) => p.capturedAt && p.providerCurrency === 'INR')
          .reduce((sum, p) => sum + (p.providerAmountPaise ?? 0), 0);
        const refundedPaise = refunds
          .filter((r) => r.status === 'PROCESSED')
          .reduce((sum, r) => sum + r.amountPaise, 0);
        const reservedRefundPaise = refunds
          .filter(
            (r) => !['PROCESSED', 'FAILED', 'REJECTED'].includes(r.status),
          )
          .reduce((sum, r) => sum + r.amountPaise, 0);
        return {
          orderId: publicId,
          commercialStatus: order.status,
          paymentStatus: order.paymentStatus,
          amountPaise: rupeesToPaise(order.total.toFixed(2)),
          currency: 'INR' as const,
          capturedPaise,
          refundedPaise,
          reservedRefundPaise,
          refundablePaise: Math.max(
            0,
            capturedPaise - refundedPaise - reservedRefundPaise,
          ),
          refundStatus: reservedRefundPaise
            ? 'PENDING'
            : refundedPaise
              ? refundedPaise >= capturedPaise
                ? 'FULL'
                : 'PARTIAL'
              : 'NONE',
          canPay:
            this.payable(order) &&
            !po?.settledPaymentId &&
            !attempts.some((p) => p.capturedAt) &&
            !po?.exceptions.length &&
            !attempts.some(
              (p) =>
                p.providerPaymentId &&
                ['PENDING', 'AUTHORIZED', 'VERIFICATION_REQUIRED'].includes(
                  p.status,
                ),
            ),
          attempts: attempts.map((p) => ({
            id: p.id,
            attemptNumber: p.attemptNumber,
            amountPaise: p.amountPaise,
            status: p.status,
            method: p.method,
            failureDescription: p.failureDescription,
            createdAt: p.createdAt.toISOString(),
            verifiedAt: p.verifiedAt?.toISOString() ?? null,
            capturedAt: p.capturedAt?.toISOString() ?? null,
            ...(actor.adminId
              ? {
                  providerPaymentId: p.providerPaymentId,
                  providerOrderId: po?.providerOrderId,
                  providerStatus: p.providerStatus,
                  providerAmountPaise: p.providerAmountPaise,
                  providerCurrency: p.providerCurrency,
                }
              : {}),
          })),
          refunds: refunds.map((r) => ({
            id: r.id,
            paymentId: r.paymentId,
            amountPaise: r.amountPaise,
            status: r.status,
            providerRefundId: r.providerRefundId,
            createdAt: r.createdAt.toISOString(),
            verifiedAt: r.verifiedAt?.toISOString() ?? null,
            ...(actor.adminId
              ? {
                  reason: r.reason,
                  initiatedBy: r.initiatedBy,
                  providerStatus: r.providerStatus,
                  failureDescription: r.failureDescription,
                }
              : {}),
          })),
          ...(actor.adminId ? { exceptions: po?.exceptions ?? [] } : {}),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  private validateOrder(po: PaymentOrder, result: ProviderOrder) {
    if (
      !result ||
      !/^order_[A-Za-z0-9]+$/.test(result.id) ||
      result.amount !== po.amountPaise ||
      result.currency !== 'INR' ||
      result.receipt !== po.id ||
      result.partial_payment === true
    )
      throw new ConflictException(
        'Provider order does not match the full order amount',
      );
    if (po.providerOrderId && result.id !== po.providerOrderId)
      throw new ConflictException('Provider order reference mismatch');
  }
  async initiate(publicId: string, key: string, actor: PaymentActor) {
    const owned = await this.owned(this.prisma, publicId, actor);
    if (
      await this.prisma.paymentOrder.findUnique({
        where: { orderId: owned.id },
      })
    )
      await this.refresh(publicId, actor);
    const prepared = await this.withOrder(
      publicId,
      actor,
      async (tx, order) => {
        if (!this.payable(order))
          throw new ConflictException('Order is not eligible for payment');
        let po = await tx.paymentOrder.findUnique({
          where: { orderId: order.id },
        });
        let create = false;
        if (!po) {
          po = await tx.paymentOrder.create({
            data: {
              orderId: order.id,
              keyId: this.provider.keyId,
              amountPaise: rupeesToPaise(order.total.toFixed(2)),
            },
          });
          create = true;
        } else {
          this.config(po);
          if (po.creationStatus === 'RETRYABLE') {
            po = await tx.paymentOrder.update({
              where: { id: po.id },
              data: { creationStatus: 'CREATING' },
            });
            create = true;
          }
        }
        if (
          await tx.paymentException.count({
            where: { paymentOrderId: po.id, status: 'OPEN' },
          })
        )
          throw new ConflictException(
            'Payment requires review before another Checkout',
          );
        const attempts = await tx.paymentAttempt.findMany({
          where: { paymentOrderId: po.id },
          orderBy: { attemptNumber: 'desc' },
        });
        if (po.settledPaymentId || attempts.some((p) => p.capturedAt))
          throw new ConflictException('A captured payment already exists');
        if (
          attempts.some(
            (p) =>
              p.providerPaymentId &&
              ['PENDING', 'AUTHORIZED', 'VERIFICATION_REQUIRED'].includes(
                p.status,
              ),
          )
        )
          throw new ConflictException(
            'Payment outcome remains uncertain. Refresh before opening Checkout again.',
          );
        const existing = attempts.find((p) => p.idempotencyKey === key);
        if (existing && !active.includes(existing.status))
          throw new ConflictException(
            'Use a new idempotency key to retry a failed attempt',
          );
        const attempt =
          existing ??
          attempts.find((p) => active.includes(p.status)) ??
          (await tx.paymentAttempt.create({
            data: {
              paymentOrderId: po.id,
              amountPaise: po.amountPaise,
              attemptNumber: (attempts[0]?.attemptNumber ?? 0) + 1,
              idempotencyKey: key,
            },
          }));
        return { po, attempt, create };
      },
    );
    let po = prepared.po;
    if (prepared.create) {
      try {
        const result = await this.provider.createOrder(po.amountPaise, po.id);
        this.validateOrder(po, result);
        po = await this.prisma.paymentOrder.update({
          where: { id: po.id },
          data: { providerOrderId: result.id, creationStatus: 'READY' },
        });
      } catch {
        await this.prisma.$transaction((tx) =>
          this.exception(tx, po, 'PROVIDER_ORDER_CREATION_UNCERTAIN'),
        );
        throw new ProviderUnavailable();
      }
    }
    if (!po.providerOrderId)
      throw new ConflictException(
        'Provider order creation is uncertain; refresh status to recover',
      );
    return {
      attemptId: prepared.attempt.id,
      keyId: this.provider.keyId,
      providerOrderId: po.providerOrderId,
      amountPaise: po.amountPaise,
      currency: 'INR' as const,
    };
  }
  async verify(publicId: string, dto: VerifyPaymentDto, actor: PaymentActor) {
    const order = await this.owned(this.prisma, publicId, actor);
    const attempt = await this.prisma.paymentAttempt.findUnique({
      where: { id: dto.attemptId },
      include: { paymentOrder: true },
    });
    if (!attempt || attempt.paymentOrder.orderId !== order.id) throw notFound();
    const po = attempt.paymentOrder;
    this.config(po);
    if (po.providerOrderId !== dto.razorpay_order_id)
      throw new BadRequestException('Provider order reference mismatch');
    this.provider.signature(
      po.providerOrderId!,
      dto.razorpay_payment_id,
      dto.razorpay_signature,
    );
    const payment = await this.provider.payment(dto.razorpay_payment_id);
    if (
      payment.id !== dto.razorpay_payment_id ||
      payment.order_id !== po.providerOrderId
    )
      throw new BadRequestException('Provider payment reference mismatch');
    await this.record(po, payment, actor);
    await this.captureAuthorized(po, payment, actor);
    return this.summary(publicId, actor);
  }
  async refresh(publicId: string, actor: PaymentActor) {
    const order = await this.owned(this.prisma, publicId, actor);
    let po = await this.prisma.paymentOrder.findUnique({
      where: { orderId: order.id },
    });
    if (!po) return this.summary(publicId, actor);
    this.config(po);
    if (!po.providerOrderId) {
      const recovered = await this.provider.recoverOrder(po.id, po.createdAt);
      if (!recovered) {
        if (
          po.creationStatus !== 'RETRYABLE' &&
          po.updatedAt > new Date(Date.now() - 30000)
        )
          throw new ConflictException(
            'Provider order creation remains uncertain. Refresh again shortly.',
          );
        await this.prisma.$transaction(async (tx) => {
          await this.lock(tx, po!.orderId);
          const current = await tx.paymentOrder.findUniqueOrThrow({
            where: { id: po!.id },
          });
          if (
            current.providerOrderId ||
            current.updatedAt > new Date(Date.now() - 30000)
          )
            return;
          await tx.paymentOrder.update({
            where: { id: current.id },
            data: { creationStatus: 'RETRYABLE' },
          });
          await tx.paymentException.updateMany({
            where: {
              paymentOrderId: current.id,
              code: 'PROVIDER_ORDER_CREATION_UNCERTAIN',
            },
            data: {
              status: 'RESOLVED',
              resolvedAt: new Date(),
              resolutionReason:
                'Provider lookup found no order; retry is restricted to the same unique receipt',
            },
          });
          await this.audit(
            tx,
            current.orderId,
            'PAYMENT_ORDER_ABSENCE_VERIFIED',
            actor,
          );
        });
        return this.summary(publicId, actor);
      }
      this.validateOrder(po, recovered);
      po = await this.prisma.paymentOrder.update({
        where: { id: po.id },
        data: { providerOrderId: recovered.id, creationStatus: 'READY' },
      });
      await this.prisma.paymentException.updateMany({
        where: {
          paymentOrderId: po.id,
          code: 'PROVIDER_ORDER_CREATION_UNCERTAIN',
        },
        data: {
          status: 'RESOLVED',
          resolutionReason: 'Recovered matching provider order by receipt',
          resolvedAt: new Date(),
        },
      });
    }
    this.validateOrder(po, await this.provider.order(po.providerOrderId!));
    const payments = await this.provider.payments(po.providerOrderId!);
    for (const payment of payments) {
      if (payment.order_id !== po.providerOrderId)
        throw new ConflictException('Provider returned an unrelated payment');
      // Independently fetch every discovered reference, including late captures.
      const fresh = await this.provider.payment(payment.id);
      if (fresh.id !== payment.id || fresh.order_id !== po.providerOrderId)
        throw new ConflictException('Provider payment reference mismatch');
      await this.record(po, fresh, actor);
      await this.captureAuthorized(po, fresh, actor);
    }
    await this.prisma.$transaction((tx) =>
      this.audit(tx, order.id, 'PAYMENT_STATUS_REFRESHED', actor),
    );
    return this.summary(publicId, actor);
  }
  private async captureAuthorized(
    po: PaymentOrder,
    payment: ProviderPayment,
    actor: PaymentActor,
  ) {
    if (
      payment.status !== 'authorized' ||
      payment.amount !== po.amountPaise ||
      payment.currency !== 'INR'
    )
      return;
    const order = await this.prisma.order.findUniqueOrThrow({
      where: { id: po.orderId },
    });
    if (!this.payable(order)) return;
    // An uncertain capture response is recovered by re-fetch, never assumed captured.
    try {
      await this.provider.capture(payment.id, po.amountPaise);
    } catch {
      /* Fetch authoritative state below. */
    }
    const fresh = await this.provider.payment(payment.id);
    if (fresh.id !== payment.id || fresh.order_id !== po.providerOrderId)
      throw new ConflictException('Provider payment reference mismatch');
    await this.record(po, fresh, actor);
  }
  private async record(
    po: PaymentOrder,
    payment: ProviderPayment,
    actor: PaymentActor,
  ) {
    if (
      !/^pay_[A-Za-z0-9]+$/.test(payment.id) ||
      !Number.isInteger(payment.amount) ||
      payment.amount <= 0 ||
      payment.amount > 2147483647 ||
      typeof payment.currency !== 'string' ||
      payment.currency.length > 10 ||
      typeof payment.status !== 'string' ||
      payment.status.length > 40
    )
      throw new ProviderUnavailable();
    const captured =
      ['captured', 'refunded'].includes(payment.status) &&
      payment.captured === true;
    const status = captured
      ? 'CAPTURED'
      : payment.status === 'failed'
        ? 'FAILED'
        : payment.status === 'authorized'
          ? 'AUTHORIZED'
          : ['created', 'pending'].includes(payment.status)
            ? 'PENDING'
            : 'VERIFICATION_REQUIRED';
    const saved = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, po.orderId);
      let attempt = await tx.paymentAttempt.findUnique({
        where: { providerPaymentId: payment.id },
      });
      if (attempt && attempt.paymentOrderId !== po.id)
        throw new ConflictException('Payment already belongs to another order');
      if (!attempt) {
        attempt = await tx.paymentAttempt.findFirst({
          where: { paymentOrderId: po.id, providerPaymentId: null },
          orderBy: { attemptNumber: 'asc' },
        });
        if (!attempt) {
          const latest = await tx.paymentAttempt.aggregate({
            where: { paymentOrderId: po.id },
            _max: { attemptNumber: true },
          });
          attempt = await tx.paymentAttempt.create({
            data: {
              paymentOrderId: po.id,
              attemptNumber: (latest._max.attemptNumber ?? 0) + 1,
              amountPaise: po.amountPaise,
              idempotencyKey: randomUUID(),
            },
          });
        }
      }
      if (
        attempt.capturedAt &&
        (!captured ||
          attempt.providerAmountPaise !== payment.amount ||
          attempt.providerCurrency !== payment.currency ||
          attempt.providerOrderId !== payment.order_id)
      ) {
        await this.exception(
          tx,
          po,
          'CONTRADICTORY_PROVIDER_FACTS',
          payment.id,
        );
        return attempt;
      }
      const result = await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: {
          providerPaymentId: payment.id,
          status,
          providerStatus: payment.status,
          providerOrderId: payment.order_id,
          providerAmountPaise: payment.amount,
          providerCurrency: payment.currency,
          method:
            typeof payment.method === 'string'
              ? payment.method.slice(0, 40)
              : null,
          failureCode:
            typeof payment.error_code === 'string'
              ? payment.error_code.slice(0, 100)
              : null,
          failureDescription:
            status === 'FAILED'
              ? 'Payment was declined by the payment provider. You may retry securely.'
              : null,
          verifiedAt: new Date(),
          ...(captured && !attempt.capturedAt
            ? { capturedAt: new Date() }
            : {}),
        },
      });
      if (
        payment.amount !== po.amountPaise ||
        payment.currency !== 'INR' ||
        payment.order_id !== po.providerOrderId
      )
        await this.exception(tx, po, 'PAYMENT_FACT_MISMATCH', payment.id);
      await this.audit(tx, po.orderId, 'PAYMENT_PROVIDER_VERIFIED', actor, {
        paymentId: result.id,
        status,
      });
      return result;
    });
    // Provider facts survive stock/fulfilment failures and can be recovered later.
    if (saved.capturedAt) await this.settle(po, saved, actor);
  }
  private async settle(
    po: PaymentOrder,
    payment: PaymentAttempt,
    actor: PaymentActor,
  ) {
    if (
      payment.providerAmountPaise !== po.amountPaise ||
      payment.providerCurrency !== 'INR' ||
      payment.providerOrderId !== po.providerOrderId
    )
      return;
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lock(tx, po.orderId);
        const order = await tx.order.findUniqueOrThrow({
          where: { id: po.orderId },
        });
        const current = await tx.paymentOrder.findUniqueOrThrow({
          where: { id: po.id },
        });
        if (current.settledPaymentId === payment.id) return;
        if (current.settledPaymentId || order.paymentStatus === 'PAID') {
          await this.exception(tx, po, 'DUPLICATE_CAPTURE', payment.id);
          return;
        }
        if (payment.providerStatus === 'refunded') {
          await this.exception(tx, po, 'CAPTURED_ALREADY_REFUNDED', payment.id);
          return;
        }
        if (!this.payable(order)) {
          await this.exception(
            tx,
            po,
            'CAPTURED_NON_PAYABLE_ORDER',
            payment.id,
          );
          return;
        }
        const lines = await tx.orderItem.findMany({
          where: { orderId: order.id },
          include: { reservation: true },
          orderBy: [{ variantId: 'asc' }, { id: 'asc' }],
        });
        if (
          lines.some(
            (l) =>
              l.fulfilmentType !== 'MADE_TO_ORDER' &&
              (!l.reservation ||
                l.reservation.status !== 'ACTIVE' ||
                l.reservation.expiresAt <= new Date()),
          )
        ) {
          await this.exception(
            tx,
            po,
            'CAPTURED_RESERVATION_UNAVAILABLE',
            payment.id,
          );
          return;
        }
        for (const line of lines)
          if (line.reservation)
            await this.inventory.consumeReservationInTransaction(
              tx,
              line.reservation.id,
            );
        await tx.order.update({
          where: { id: order.id },
          data: { paymentStatus: 'PAID', status: 'CONFIRMED' },
        });
        await tx.paymentOrder.update({
          where: { id: po.id },
          data: { settledPaymentId: payment.id },
        });
        await tx.paymentException.updateMany({
          where: {
            paymentOrderId: po.id,
            code: 'SETTLEMENT_PROCESSING_FAILED',
          },
          data: {
            status: 'RESOLVED',
            resolvedAt: new Date(),
            resolutionReason: 'Settlement recovered',
          },
        });
        await this.notify(tx, order.id, 'PAYMENT_CONFIRMED', payment.id);
        await this.audit(tx, order.id, 'ORDER_PAYMENT_SETTLED', actor, {
          paymentId: payment.id,
        });
      });
    } catch {
      await this.prisma.$transaction((tx) =>
        this.exception(tx, po, 'SETTLEMENT_PROCESSING_FAILED', payment.id),
      );
    }
  }
  async refund(
    publicId: string,
    paymentId: string,
    dto: RefundDto,
    actor: PaymentActor,
  ) {
    // Reserve first, commit, then perform the external operation. Unknown outcomes
    // retain their reservation and always retry the SAME provider idempotency key.
    const saved = await this.withOrder(publicId, actor, async (tx, order) => {
      const payment = await tx.paymentAttempt.findUnique({
        where: { id: paymentId },
        include: { paymentOrder: true, refunds: true },
      });
      if (!payment || payment.paymentOrder.orderId !== order.id)
        throw notFound();
      this.config(payment.paymentOrder);
      if (
        !payment.capturedAt ||
        !payment.providerPaymentId ||
        payment.providerCurrency !== 'INR'
      )
        throw new ConflictException(
          'Only captured INR payments can be refunded',
        );
      const old = await tx.paymentRefund.findUnique({
        where: { idempotencyKey: dto.idempotencyKey },
      });
      if (old) {
        if (
          old.paymentId !== paymentId ||
          old.amountPaise !== dto.amountPaise ||
          old.reason !== dto.reason
        )
          throw new ConflictException(
            'Idempotency key is bound to another refund request',
          );
        return old;
      }
      if (
        dto.amountPaise >
        refundable(payment.providerAmountPaise!, payment.refunds)
      )
        throw new ConflictException(
          'Refund exceeds the remaining refundable amount',
        );
      const refund = await tx.paymentRefund.create({
        data: {
          paymentId,
          idempotencyKey: dto.idempotencyKey,
          amountPaise: dto.amountPaise,
          reason: dto.reason,
          initiatedBy: actor.adminId,
        },
      });
      await this.audit(tx, order.id, 'REFUND_REQUESTED', actor, {
        refundId: refund.id,
        amountPaise: refund.amountPaise,
        reason: refund.reason,
      });
      return refund;
    });
    return this.refreshRefund(saved.id, actor);
  }
  async refundDetail(id: string) {
    const refund = await this.prisma.paymentRefund.findUnique({
      where: { id },
      include: {
        payment: {
          include: {
            paymentOrder: {
              include: { order: { select: { publicId: true } } },
            },
          },
        },
      },
    });
    if (!refund) throw notFound();
    return {
      id: refund.id,
      paymentId: refund.paymentId,
      orderId: refund.payment.paymentOrder.order.publicId,
      amountPaise: refund.amountPaise,
      reason: refund.reason,
      status: refund.status,
      providerRefundId: refund.providerRefundId,
      providerStatus: refund.providerStatus,
      verifiedAt: refund.verifiedAt,
      failureDescription: refund.failureDescription,
      createdAt: refund.createdAt.toISOString(),
      initiatedBy: refund.initiatedBy,
    };
  }
  async refreshRefund(id: string, actor: PaymentActor) {
    const refund = await this.prisma.paymentRefund.findUnique({
      where: { id },
      include: { payment: { include: { paymentOrder: true } } },
    });
    if (!refund) throw notFound();
    const po = refund.payment.paymentOrder;
    this.config(po);
    if (
      !refund.providerRefundId &&
      ['REJECTED', 'FAILED'].includes(refund.status)
    )
      return this.refundDetail(id);
    let result: ProviderRefund;
    if (refund.providerRefundId)
      result = await this.provider.getRefund(refund.providerRefundId);
    else {
      try {
        const discovered = (
          await this.provider.refundsForPayment(
            refund.payment.providerPaymentId!,
          )
        ).filter((r) => r.receipt === refund.idempotencyKey);
        if (discovered.length > 1)
          throw new ConflictException(
            'Multiple provider refunds require manual review',
          );
        result =
          discovered[0] ??
          (await this.provider.refund(
            refund.payment.providerPaymentId!,
            refund.amountPaise,
            refund.idempotencyKey,
          ));
      } catch (error) {
        if (!(error instanceof ProviderRejected)) throw error;
        await this.prisma.$transaction(async (tx) => {
          await this.lock(tx, po.orderId);
          const current = await tx.paymentRefund.findUniqueOrThrow({
            where: { id },
          });
          if (current.providerRefundId) return;
          await tx.paymentRefund.update({
            where: { id },
            data: {
              status: 'REJECTED',
              providerStatus: 'request_rejected',
              failureDescription: 'Provider rejected the refund request',
              verifiedAt: new Date(),
            },
          });
          await this.audit(tx, po.orderId, 'REFUND_PROVIDER_REJECTED', actor, {
            refundId: id,
          });
        });
        return this.refundDetail(id);
      }
    }
    if (
      !result ||
      !/^rfnd_[A-Za-z0-9]+$/.test(result.id) ||
      result.payment_id !== refund.payment.providerPaymentId ||
      result.amount !== refund.amountPaise ||
      result.currency !== 'INR' ||
      (refund.providerRefundId && refund.providerRefundId !== result.id)
    )
      throw new ConflictException(
        'Provider refund reference or amount mismatch',
      );
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, po.orderId);
      const current = await tx.paymentRefund.findUniqueOrThrow({
        where: { id },
      });
      const status =
        result.status === 'processed'
          ? 'PROCESSED'
          : result.status === 'failed'
            ? 'FAILED'
            : 'PENDING';
      if (current.status === 'PROCESSED' && status !== 'PROCESSED') {
        await this.exception(tx, po, 'CONTRADICTORY_REFUND_FACTS', id);
        return;
      }
      await tx.paymentRefund.update({
        where: { id },
        data: {
          providerRefundId: result.id,
          providerStatus: result.status.slice(0, 40),
          status,
          verifiedAt: new Date(),
          failureDescription:
            status === 'FAILED' ? 'Provider confirmed refund failure' : null,
        },
      });
      await this.notify(tx, po.orderId, 'REFUND_INITIATED', id);
      if (['PROCESSED', 'FAILED'].includes(status))
        await this.notify(tx, po.orderId, `REFUND_${status}`, id);
      await this.audit(tx, po.orderId, 'REFUND_PROVIDER_REFRESHED', actor, {
        refundId: id,
        status,
      });
    });
    return this.refundDetail(id);
  }
  async list(query: PaymentQueryDto) {
    const where: Prisma.PaymentAttemptWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.refundStatus
        ? { refunds: { some: { status: query.refundStatus } } }
        : {}),
      ...(query.search
        ? {
            OR: [
              { providerPaymentId: { contains: query.search } },
              { paymentOrder: { providerOrderId: { contains: query.search } } },
              ...(/^[0-9a-f-]{36}$/i.test(query.search)
                ? [{ paymentOrder: { order: { publicId: query.search } } }]
                : []),
            ],
          }
        : {}),
    };
    const [total, rows] = await this.prisma.$transaction([
      this.prisma.paymentAttempt.count({ where }),
      this.prisma.paymentAttempt.findMany({
        where,
        include: {
          refunds: true,
          paymentOrder: { include: { order: { select: { publicId: true } } } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit,
        skip: (query.page - 1) * query.limit,
      }),
    ]);
    return {
      total,
      page: query.page,
      limit: query.limit,
      items: rows.map((p) => ({
        id: p.id,
        orderId: p.paymentOrder.order.publicId,
        amountPaise: p.amountPaise,
        status: p.status,
        providerPaymentId: p.providerPaymentId,
        providerOrderId: p.paymentOrder.providerOrderId,
        createdAt: p.createdAt,
        refundStatus: p.refunds.some((r) =>
          ['PENDING', 'REQUESTED'].includes(r.status),
        )
          ? 'PENDING'
          : p.refunds.some((r) => r.status === 'PROCESSED')
            ? 'PROCESSED'
            : 'NONE',
      })),
    };
  }
  async detail(id: string, actor: PaymentActor) {
    const p = await this.prisma.paymentAttempt.findUnique({
      where: { id },
      include: { paymentOrder: { include: { order: true } } },
    });
    if (!p) throw notFound();
    return this.summary(p.paymentOrder.order.publicId, actor);
  }
  async exceptions(query: PaymentQueryDto) {
    const [total, items] = await this.prisma.$transaction([
      this.prisma.paymentException.count(),
      this.prisma.paymentException.findMany({
        include: {
          paymentOrder: {
            select: {
              providerOrderId: true,
              order: { select: { publicId: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit,
        skip: (query.page - 1) * query.limit,
      }),
    ]);
    return {
      total,
      page: query.page,
      limit: query.limit,
      items: items.map((p) => ({
        id: p.id,
        code: p.code,
        status: p.status,
        orderId: p.paymentOrder.order.publicId,
        providerOrderId: p.paymentOrder.providerOrderId,
        resolutionReason: p.resolutionReason,
        createdAt: p.createdAt,
      })),
    };
  }
  async resolve(id: string, reason: string, actor: PaymentActor) {
    return this.prisma.$transaction(async (tx) => {
      const exception = await tx.paymentException.findUnique({ where: { id } });
      if (!exception) throw notFound();
      await this.lock(
        tx,
        (
          await tx.paymentOrder.findUniqueOrThrow({
            where: { id: exception.paymentOrderId },
          })
        ).orderId,
      );
      await tx.paymentException.update({
        where: { id },
        data: {
          status: 'RESOLVED',
          resolutionReason: reason,
          resolvedBy: actor.adminId,
          resolvedAt: new Date(),
        },
      });
      await this.audit(
        tx,
        exception.paymentOrderId,
        'PAYMENT_EXCEPTION_REVIEWED',
        actor,
        { exceptionId: id, reason },
      );
      return { id, status: 'RESOLVED' };
    });
  }
}
