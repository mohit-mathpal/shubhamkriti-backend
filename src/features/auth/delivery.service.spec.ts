import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import {
  ResendPasswordResetDeliveryService,
  TwilioSmsDeliveryService,
} from './delivery.service.js';

const values: Record<string, unknown> = {
  TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
  TWILIO_API_KEY_SID: `SK${'b'.repeat(32)}`,
  TWILIO_API_KEY_SECRET: 'twilio-secret-value',
  TWILIO_FROM_NUMBER: '+15551234567',
  RESEND_API_KEY: 'resend-secret-value',
  RESEND_FROM_EMAIL: 'Security <security@example.com>',
  PASSWORD_RESET_URL_BASE: 'https://admin.example.com/reset-password',
  DELIVERY_TIMEOUT_MS: 1_000,
};
const config = {
  getOrThrow: vi.fn((key: string) => {
    if (!(key in values)) throw new Error(`Missing ${key}`);
    return values[key];
  }),
} as unknown as ConfigService<EnvironmentVariables, true>;

describe('external authentication delivery providers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts a validated Twilio message response', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ sid: `SM${'c'.repeat(32)}`, status: 'queued' }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      new TwilioSmsDeliveryService(config).deliver('+919876543210', '123456'),
    ).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/Messages.json');
    expect(init.body.toString()).toContain('To=%2B919876543210');
    expect(init.body.toString()).toContain('123456');
  });

  it('accepts a validated Resend response and sends a reset link', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'email-id' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      new ResendPasswordResetDeliveryService(config).deliver(
        'admin@example.com',
        'reset-token',
      ),
    ).resolves.toBeUndefined();
    const sent = JSON.parse(fetchMock.mock.calls[0]![1].body as string) as {
      to: string[];
      text: string;
    };
    expect(sent.to).toEqual(['admin@example.com']);
    expect(sent.text).toContain('token=reset-token');
  });

  it.each([
    [
      'provider rejection',
      vi.fn().mockResolvedValue(new Response('{}', { status: 401 })),
    ],
    [
      'provider timeout',
      vi.fn().mockRejectedValue(new DOMException('timeout', 'AbortError')),
    ],
    [
      'invalid provider response',
      vi.fn().mockResolvedValue(new Response('{}', { status: 200 })),
    ],
  ])('handles %s without exposing secrets', async (_name, fetchMock) => {
    vi.stubGlobal('fetch', fetchMock);
    const outcome = new TwilioSmsDeliveryService(config).deliver(
      '+919876543210',
      '654321',
    );
    await expect(outcome).rejects.toThrow(
      'Authentication delivery provider is unavailable',
    );
    await expect(outcome).rejects.not.toThrow(/654321|twilio-secret-value/u);
  });

  it('requires a separate customer recovery URL and fails closed when it is missing', () => {
    expect(() =>
      new ResendPasswordResetDeliveryService(config).assertAvailable(
        'customer',
      ),
    ).toThrow('Authentication delivery provider is unavailable');
  });

  it('uses the customer recovery URL fragment without changing administrator delivery', async () => {
    const customerConfig = {
      getOrThrow: (key: keyof EnvironmentVariables) =>
        key === 'CUSTOMER_PASSWORD_RESET_URL_BASE'
          ? 'https://shop.example.com/account/reset-password'
          : config.getOrThrow(key),
    } as ConfigService<EnvironmentVariables, true>;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'fixture-email-id' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await new ResendPasswordResetDeliveryService(customerConfig).deliver(
      'customer@example.com',
      'fixture-token',
      'customer',
    );
    const payload = JSON.parse(fetchMock.mock.calls[0]![1].body as string) as {
      subject: string;
      text: string;
    };
    expect(payload.text).toContain(
      'https://shop.example.com/account/reset-password#token=fixture-token',
    );
    expect(payload.subject).not.toContain('administrator');
  });
});
