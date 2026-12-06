import { ConfigService } from '@nestjs/config';
import {
  Injectable,
  ServiceUnavailableException,
  BadRequestException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ProviderOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  partial_payment?: boolean;
}
export interface ProviderPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  captured: boolean;
  method?: string;
  error_code?: string;
}
export interface ProviderRefund {
  receipt?: string | null;
  id: string;
  payment_id: string;
  amount: number;
  currency: string;
  status: string;
}
export class ProviderUnavailable extends ServiceUnavailableException {
  constructor() {
    super('Payment provider unavailable. Refresh status before retrying.');
  }
}
export class ProviderRejected extends BadRequestException {
  constructor() {
    super('The payment provider rejected this refund request.');
  }
}
export function assertTestPaymentConfig(
  mode: unknown,
  key: unknown,
  secret: unknown,
) {
  if (
    mode !== 'test' ||
    typeof key !== 'string' ||
    !/^rzp_test_[A-Za-z0-9]+$/.test(key) ||
    typeof secret !== 'string' ||
    !secret.trim() ||
    secret !== secret.trim()
  )
    throw new Error(
      'Razorpay requires RAZORPAY_MODE=test and valid test credentials',
    );
}
export function rupeesToPaise(value: string): number {
  if (!/^\d+(\.\d{1,2})?$/.test(value))
    throw new BadRequestException('Invalid order amount');
  const [rupees, fraction = ''] = value.split('.');
  const amount = BigInt(rupees!) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (amount <= 0n || amount > 2147483647n)
    throw new BadRequestException(
      'Order amount outside supported payment range',
    );
  return Number(amount);
}
@Injectable()
export class RazorpayService {
  readonly keyId: string;
  private readonly secret: string;
  constructor(config: ConfigService) {
    this.keyId = config.get<string>('RAZORPAY_KEY_ID') ?? '';
    this.secret = config.get<string>('RAZORPAY_KEY_SECRET') ?? '';
    assertTestPaymentConfig(
      config.get('RAZORPAY_MODE'),
      this.keyId,
      this.secret,
    );
  }
  signature(orderId: string, paymentId: string, signature: string) {
    const expected = createHmac('sha256', this.secret)
      .update(`${orderId}|${paymentId}`)
      .digest();
    if (
      !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(expected, Buffer.from(signature, 'hex'))
    )
      throw new BadRequestException('Invalid payment signature');
  }
  async request<T>(
    path: string,
    method = 'GET',
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    try {
      const response = await fetch(`https://api.razorpay.com/v1/${path}`, {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`${this.keyId}:${this.secret}`).toString('base64')}`,
          'content-type': 'application/json',
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      });
      if (!response.ok) {
        if (response.status === 400 && path.endsWith('/refund'))
          throw new ProviderRejected();
        throw new ProviderUnavailable();
      }
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof ProviderRejected) throw error;
      throw new ProviderUnavailable();
    }
  }
  createOrder(amount: number, receipt: string) {
    return this.request<ProviderOrder>('orders', 'POST', {
      amount,
      currency: 'INR',
      receipt,
      partial_payment: false,
      payment: { capture: 'automatic' },
    });
  }
  order(id: string) {
    return this.request<ProviderOrder>(`orders/${encodeURIComponent(id)}`);
  }
  payment(id: string) {
    return this.request<ProviderPayment>(`payments/${encodeURIComponent(id)}`);
  }
  async payments(id: string) {
    const result: ProviderPayment[] = [];
    for (let skip = 0; skip < 2000; skip += 100) {
      const page = await this.request<{ items: ProviderPayment[] }>(
        `orders/${encodeURIComponent(id)}/payments?count=100&skip=${skip}`,
      );
      if (!Array.isArray(page.items)) throw new ProviderUnavailable();
      result.push(...page.items);
      if (page.items.length < 100) return result;
    }
    throw new ProviderUnavailable();
  }
  async recoverOrder(receipt: string, since: Date) {
    for (let skip = 0; skip < 2000; skip += 100) {
      const page = await this.request<{ items: ProviderOrder[] }>(
        `orders?from=${Math.floor(since.getTime() / 1000) - 60}&receipt=${encodeURIComponent(receipt)}&count=100&skip=${skip}`,
      );
      if (!Array.isArray(page.items)) throw new ProviderUnavailable();
      const matches = page.items.filter((item) => item.receipt === receipt);
      if (matches.length > 1) throw new ProviderUnavailable();
      if (matches.length === 1) return matches[0]!;
      if (page.items.length < 100) return null;
    }
    throw new ProviderUnavailable();
  }
  capture(id: string, amount: number) {
    return this.request<ProviderPayment>(
      `payments/${encodeURIComponent(id)}/capture`,
      'POST',
      { amount, currency: 'INR' },
    );
  }
  refund(payment: string, amount: number, key: string) {
    return this.request<ProviderRefund>(
      `payments/${encodeURIComponent(payment)}/refund`,
      'POST',
      { amount, speed: 'normal', receipt: key },
      { 'X-Refund-Idempotency': key },
    );
  }
  async refundsForPayment(id: string) {
    const result: ProviderRefund[] = [];
    for (let skip = 0; skip < 2000; skip += 100) {
      const page = await this.request<{ items: ProviderRefund[] }>(
        `payments/${encodeURIComponent(id)}/refunds?count=100&skip=${skip}`,
      );
      if (!Array.isArray(page.items)) throw new ProviderUnavailable();
      result.push(...page.items);
      if (page.items.length < 100) return result;
    }
    throw new ProviderUnavailable();
  }
  getRefund(id: string) {
    return this.request<ProviderRefund>(`refunds/${encodeURIComponent(id)}`);
  }
}
