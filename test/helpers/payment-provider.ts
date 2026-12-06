import { ConfigService } from '@nestjs/config';
import { randomUUID, createHmac } from 'node:crypto';
import {
  RazorpayService,
  type ProviderOrder,
  type ProviderPayment,
  type ProviderRefund,
} from '../../src/features/payments/razorpay.service.js';
export class TestRazorpay extends RazorpayService {
  orders = new Map<string, ProviderOrder>();
  paymentsById = new Map<string, ProviderPayment>();
  refunds = new Map<string, ProviderRefund>();
  createCalls = 0;
  refundCalls = 0;
  captureCalls = 0;
  captureEnabled = true;
  networkFailure = false;
  lostCreate = false;
  lostRefund = false;
  refundState = 'pending';
  constructor() {
    super(
      new ConfigService({
        RAZORPAY_MODE: 'test',
        RAZORPAY_KEY_ID: 'rzp_test_fixture',
        RAZORPAY_KEY_SECRET: 'fixture-secret',
      }),
    );
  }
  private id(prefix: string) {
    return prefix + randomUUID().replaceAll('-', '');
  }
  override async createOrder(amount: number, receipt: string) {
    this.createCalls++;
    const p = {
      id: this.id('order_'),
      amount,
      currency: 'INR',
      receipt,
      partial_payment: false,
    };
    this.orders.set(p.id, p);
    if (this.lostCreate) {
      this.lostCreate = false;
      throw new Error('Network response lost');
    }
    return p;
  }
  override async order(id: string) {
    if (this.networkFailure) throw new Error('Network unavailable');
    return this.orders.get(id)!;
  }
  override async recoverOrder(receipt: string) {
    return [...this.orders.values()].find((p) => p.receipt === receipt) ?? null;
  }
  override async payments(id: string) {
    if (this.networkFailure) throw new Error('Network unavailable');
    return [...this.paymentsById.values()].filter((p) => p.order_id === id);
  }
  override async payment(id: string) {
    if (this.networkFailure) throw new Error('Network unavailable');
    return this.paymentsById.get(id)!;
  }
  override async capture(id: string) {
    this.captureCalls++;
    const p = this.paymentsById.get(id)!;
    if (this.captureEnabled)
      Object.assign(p, { status: 'captured', captured: true });
    return p;
  }
  override async refund(payment: string, amount: number, key: string) {
    this.refundCalls++;
    const old = this.refunds.get(key);
    if (old) return old;
    const p = {
      id: this.id('rfnd_'),
      payment_id: payment,
      receipt: key,
      amount,
      currency: 'INR',
      status: this.refundState,
    };
    this.refunds.set(key, p);
    if (this.lostRefund) {
      this.lostRefund = false;
      throw new Error('Network response lost');
    }
    return p;
  }
  override async refundsForPayment(id: string) {
    return [...this.refunds.values()].filter((r) => r.payment_id === id);
  }
  override async getRefund(id: string) {
    return [...this.refunds.values()].find((p) => p.id === id)!;
  }
  add(orderId: string, status = 'captured', amount?: number) {
    const payment = {
      id: this.id('pay_'),
      order_id: orderId,
      amount: amount ?? this.orders.get(orderId)!.amount,
      currency: 'INR',
      status,
      captured: status === 'captured',
      method: 'card',
    };
    this.paymentsById.set(payment.id, payment);
    return payment;
  }
  response(
    intent: { attemptId: string; providerOrderId: string },
    payment: ProviderPayment,
  ) {
    return {
      attemptId: intent.attemptId,
      razorpay_order_id: intent.providerOrderId,
      razorpay_payment_id: payment.id,
      razorpay_signature: createHmac('sha256', 'fixture-secret')
        .update(`${intent.providerOrderId}|${payment.id}`)
        .digest('hex'),
    };
  }
}
