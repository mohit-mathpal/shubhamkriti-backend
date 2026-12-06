import { ConfigService } from '@nestjs/config';
import { randomUUID, createHmac } from 'node:crypto';
import { RazorpayService, } from '../dist/features/payments/razorpay.service.js';
export class TestRazorpay extends RazorpayService {
    orders = new Map();
    paymentsById = new Map();
    refunds = new Map();
    createCalls = 0;
    refundCalls = 0;
    captureCalls = 0;
    captureEnabled = true;
    networkFailure = false;
    lostCreate = false;
    lostRefund = false;
    refundState = 'pending';
    constructor() {
        super(new ConfigService({
            RAZORPAY_MODE: 'test',
            RAZORPAY_KEY_ID: 'rzp_test_fixture',
            RAZORPAY_KEY_SECRET: 'fixture-secret',
        }));
    }
    id(prefix) {
        return prefix + randomUUID().replaceAll('-', '');
    }
    async createOrder(amount, receipt) {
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
    async order(id) {
        if (this.networkFailure)
            throw new Error('Network unavailable');
        return this.orders.get(id);
    }
    async recoverOrder(receipt) {
        return [...this.orders.values()].find((p) => p.receipt === receipt) ?? null;
    }
    async payments(id) {
        if (this.networkFailure)
            throw new Error('Network unavailable');
        return [...this.paymentsById.values()].filter((p) => p.order_id === id);
    }
    async payment(id) {
        if (this.networkFailure)
            throw new Error('Network unavailable');
        return this.paymentsById.get(id);
    }
    async capture(id) {
        this.captureCalls++;
        const p = this.paymentsById.get(id);
        if (this.captureEnabled)
            Object.assign(p, { status: 'captured', captured: true });
        return p;
    }
    async refund(payment, amount, key) {
        this.refundCalls++;
        const old = this.refunds.get(key);
        if (old)
            return old;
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
    async refundsForPayment(id) {
        return [...this.refunds.values()].filter((r) => r.payment_id === id);
    }
    async getRefund(id) {
        return [...this.refunds.values()].find((p) => p.id === id);
    }
    add(orderId, status = 'captured', amount) {
        const payment = {
            id: this.id('pay_'),
            order_id: orderId,
            amount: amount ?? this.orders.get(orderId).amount,
            currency: 'INR',
            status,
            captured: status === 'captured',
            method: 'card',
        };
        this.paymentsById.set(payment.id, payment);
        return payment;
    }
    response(intent, payment) {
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
