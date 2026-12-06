import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  RazorpayService,
  rupeesToPaise,
  assertTestPaymentConfig,
} from './razorpay.service.js';
import { refundable } from './payments.service.js';
import {
  InitiatePaymentDto,
  RefundDto,
} from './payments.dto.js';
const config = new ConfigService({
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_fixture',
  RAZORPAY_KEY_SECRET: 'fixture-secret',
});
describe('Wave 2 payment financial and provider boundaries', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('converts authoritative order snapshot without floating point', () => {
    expect(rupeesToPaise('25000.00')).toBe(2500000);
    expect(rupeesToPaise('1234.50')).toBe(123450);
    expect(rupeesToPaise('0.01')).toBe(1);
  });
  it.each(['1.001', '-10', 'NaN', '0', '21474836.48'])(
    'rejects unsupported order amount %s',
    (amount) => expect(() => rupeesToPaise(amount)).toThrow(),
  );
  it.each([
    ['live', 'rzp_live_key', 'secret'],
    ['test', 'rzp_live_key', 'secret'],
    [undefined, 'rzp_test_key', 'secret'],
    ['test', 'rzp_test_key', ''],
  ])('fails closed on configuration %s', (mode, key, secret) =>
    expect(() => assertTestPaymentConfig(mode, key, secret)).toThrow(),
  );
  it('verifies HMAC using the stored order and rejects substitution', () => {
    const client = new RazorpayService(config);
    const signature = createHmac('sha256', 'fixture-secret')
      .update('order_abc|pay_abc')
      .digest('hex');
    expect(() =>
      client.signature('order_abc', 'pay_abc', signature),
    ).not.toThrow();
    expect(() =>
      client.signature('order_other', 'pay_abc', signature),
    ).toThrow();
    expect(() =>
      client.signature('order_abc', 'pay_other', signature),
    ).toThrow();
    expect(() => client.signature('order_abc', 'pay_abc', '00')).toThrow();
  });
  it.each([
    'amountPaise',
    'amount',
    'advance',
    'percentage',
    'partialPayment',
    'balancePayment',
  ])('rejects client payment field %s', (field) => {
    const dto = plainToInstance(InitiatePaymentDto, {
      idempotencyKey: '3bcf8f6e-81b2-4afd-aeff-1d9027435d51',
      [field]: 500000,
    });
    expect(
      validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).length,
    ).toBeGreaterThan(0);
  });
  it('requires positive integer numeric refunds and reason', () => {
    for (const amountPaise of [0, -1, 1.2, '100']) {
      const dto = plainToInstance(
        RefundDto,
        {
          idempotencyKey: '3bcf8f6e-81b2-4afd-aeff-1d9027435d51',
          amountPaise,
          reason: 'Return',
        },
        { enableImplicitConversion: true },
      );
      expect(validateSync(dto).length).toBeGreaterThan(0);
    }
  });
  it('reserves uncertain refunds and releases only confirmed failures', () => {
    expect(
      refundable(2500000, [
        { status: 'PROCESSED', amountPaise: 500000 },
        { status: 'REQUESTED', amountPaise: 1000000 },
        { status: 'PENDING', amountPaise: 1000000 },
        { status: 'FAILED', amountPaise: 1000000 },
      ]),
    ).toBe(0);
  });
  it('sends full INR orders with partial_payment disabled and auto capture', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ id: 'order_abc' }));
    vi.stubGlobal('fetch', fetcher);
    await new RazorpayService(config).createOrder(2500000, 'receipt');
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toMatchObject({
      amount: 2500000,
      currency: 'INR',
      partial_payment: false,
      payment: { capture: 'automatic' },
    });
    expect(fetcher.mock.calls[0]![0]).toBe(
      'https://api.razorpay.com/v1/orders',
    );
  });
  it('reuses the provider refund idempotency header', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(Response.json({ id: 'rfnd_test' }));
    vi.stubGlobal('fetch', fetcher);
    await new RazorpayService(config).refund(
      'pay_abc',
      500000,
      'stable-idempotency-key',
    );
    expect(fetcher.mock.calls[0]![1].headers['X-Refund-Idempotency']).toBe(
      'stable-idempotency-key',
    );
  });
  it('sanitizes network/provider errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('fixture-secret')),
    );
    await expect(
      new RazorpayService(config).payment('pay_abc'),
    ).rejects.toThrow('Payment provider unavailable');
  });
});
