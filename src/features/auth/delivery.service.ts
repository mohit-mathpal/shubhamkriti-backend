import {
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeliveryAdapter,
  EnvironmentVariables,
} from '../../config/environment.validation.js';

export const OTP_DELIVERY = Symbol('OTP_DELIVERY');
export const PASSWORD_RESET_DELIVERY = Symbol('PASSWORD_RESET_DELIVERY');

export interface OtpDelivery {
  assertAvailable(): void;
  deliver(phoneNumber: string, otp: string): Promise<void>;
}

export interface PasswordResetDelivery {
  assertAvailable(domain?: 'customer'): void;
  deliver(email: string, token: string, domain?: 'customer'): Promise<void>;
}

@Injectable()
export class DevelopmentDeliveryService
  implements OtpDelivery, PasswordResetDelivery
{
  private readonly commerce = new Map<
    string,
    { email: string; subject: string; text: string }
  >();
  async deliverCommerce(
    email: string,
    subject: string,
    text: string,
    key: string,
  ): Promise<void> {
    if (!this.commerce.has(key))
      this.commerce.set(key, { email, subject, text });
  }
  takeCommerce(key: string) {
    const message = this.commerce.get(key);
    this.commerce.delete(key);
    return message;
  }
  private readonly otpByPhone = new Map<string, string>();
  private readonly resetByEmail = new Map<string, string>();
  private readonly customerResetByEmail = new Map<string, string>();

  assertAvailable(): void {}

  async deliver(
    destination: string,
    secret: string,
    domain?: 'customer',
  ): Promise<void> {
    if (destination.startsWith('+')) this.otpByPhone.set(destination, secret);
    else if (domain === 'customer')
      this.customerResetByEmail.set(destination, secret);
    else this.resetByEmail.set(destination, secret);
  }

  /** Test-only accessor; secrets are never logged or returned by controllers. */
  takeOtp(phoneNumber: string): string | undefined {
    const value = this.otpByPhone.get(phoneNumber);
    this.otpByPhone.delete(phoneNumber);
    return value;
  }

  /** Test-only accessor; secrets are never logged or returned by controllers. */
  takeResetToken(email: string, domain?: 'customer'): string | undefined {
    const map =
      domain === 'customer' ? this.customerResetByEmail : this.resetByEmail;
    const value = map.get(email);
    map.delete(email);
    return value;
  }
}

@Injectable()
export class TwilioSmsDeliveryService implements OtpDelivery {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  assertAvailable(): void {
    this.settings();
  }

  async deliver(phoneNumber: string, otp: string): Promise<void> {
    const settings = this.settings();
    const body = new URLSearchParams({
      To: phoneNumber,
      From: settings.from,
      Body: `Your Shubhamkriti verification code is ${otp}. It expires shortly.`,
    });
    let response: Response;
    try {
      response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${settings.accountSid}/Messages.json`,
        {
          method: 'POST',
          headers: {
            authorization: `Basic ${Buffer.from(`${settings.apiKeySid}:${settings.apiKeySecret}`, 'utf8').toString('base64')}`,
            'content-type': 'application/x-www-form-urlencoded',
          },
          body,
          signal: AbortSignal.timeout(settings.timeoutMs),
        },
      );
    } catch {
      throw deliveryFailure();
    }
    const payload = await readJson(response);
    const record = isRecord(payload) ? payload : undefined;
    if (
      !response.ok ||
      typeof record?.sid !== 'string' ||
      !/^(SM|MM)[0-9a-f]{32}$/iu.test(record.sid) ||
      typeof record.status !== 'string' ||
      ['failed', 'undelivered', 'canceled'].includes(record.status)
    ) {
      throw deliveryFailure();
    }
  }

  private settings() {
    const accountSid = this.config.getOrThrow<string>('TWILIO_ACCOUNT_SID');
    const apiKeySid = this.config.getOrThrow<string>('TWILIO_API_KEY_SID');
    const apiKeySecret = this.config.getOrThrow<string>(
      'TWILIO_API_KEY_SECRET',
    );
    const from = this.config.getOrThrow<string>('TWILIO_FROM_NUMBER');
    if (
      !/^AC[0-9a-f]{32}$/iu.test(accountSid) ||
      !/^SK[0-9a-f]{32}$/iu.test(apiKeySid) ||
      apiKeySecret.length === 0 ||
      !/^\+[1-9][0-9]{1,14}$/u.test(from)
    ) {
      throw deliveryFailure();
    }
    return {
      accountSid,
      apiKeySid,
      apiKeySecret,
      from,
      timeoutMs: this.config.getOrThrow<number>('DELIVERY_TIMEOUT_MS'),
    };
  }
}

@Injectable()
export class ResendPasswordResetDeliveryService implements PasswordResetDelivery {
  async deliverCommerce(
    email: string,
    subject: string,
    text: string,
    key: string,
  ): Promise<void> {
    const apiKey = this.config.getOrThrow<string>('RESEND_API_KEY');
    const from = this.config.getOrThrow<string>('RESEND_FROM_EMAIL');
    if (!apiKey || !from) throw deliveryFailure();
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + apiKey,
          'content-type': 'application/json',
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ from, to: [email], subject, text }),
        signal: AbortSignal.timeout(
          this.config.getOrThrow<number>('DELIVERY_TIMEOUT_MS'),
        ),
      });
      const payload = await readJson(response);
      if (
        !response.ok ||
        !isRecord(payload) ||
        typeof payload.id !== 'string' ||
        !payload.id
      )
        throw deliveryFailure();
    } catch {
      throw deliveryFailure();
    }
  }

  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  assertAvailable(domain?: 'customer'): void {
    try {
      this.settings(domain);
    } catch {
      throw deliveryFailure();
    }
  }

  async deliver(
    email: string,
    token: string,
    domain?: 'customer',
  ): Promise<void> {
    const settings = this.settings(domain);
    const resetUrl = new URL(settings.resetUrlBase);
    if (domain === 'customer')
      resetUrl.hash = new URLSearchParams({ token }).toString();
    else resetUrl.searchParams.set('token', token);
    let response: Response;
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${settings.apiKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          from: settings.from,
          to: [email],
          subject:
            domain === 'customer'
              ? 'Reset your Shubhamkriti password'
              : 'Reset your Shubhamkriti administrator password',
          text: `Use this one-time link to reset your password: ${resetUrl.toString()}`,
        }),
        signal: AbortSignal.timeout(settings.timeoutMs),
      });
    } catch {
      throw deliveryFailure();
    }
    const payload = await readJson(response);
    if (
      !response.ok ||
      !isRecord(payload) ||
      typeof payload.id !== 'string' ||
      payload.id.length === 0
    ) {
      throw deliveryFailure();
    }
  }

  private settings(domain?: 'customer') {
    const apiKey = this.config.getOrThrow<string>('RESEND_API_KEY');
    const from = this.config.getOrThrow<string>('RESEND_FROM_EMAIL');
    const resetUrlBase = this.config.getOrThrow<string>(
      domain === 'customer'
        ? 'CUSTOMER_PASSWORD_RESET_URL_BASE'
        : 'PASSWORD_RESET_URL_BASE',
    );
    let resetUrl: URL;
    try {
      resetUrl = new URL(resetUrlBase);
    } catch {
      throw deliveryFailure();
    }
    if (
      apiKey.length === 0 ||
      from.length === 0 ||
      resetUrl.protocol !== 'https:'
    ) {
      throw deliveryFailure();
    }
    return {
      apiKey,
      from,
      resetUrlBase: resetUrl.toString(),
      timeoutMs: this.config.getOrThrow<number>('DELIVERY_TIMEOUT_MS'),
    };
  }
}

@Injectable()
export class ExternalDeliveryUnavailableService
  implements OtpDelivery, PasswordResetDelivery
{
  assertAvailable(): never {
    throw deliveryFailure();
  }

  async deliver(): Promise<never> {
    throw deliveryFailure();
  }
}

export function otpDeliveryFactory(
  config: ConfigService<EnvironmentVariables, true>,
  development: DevelopmentDeliveryService,
  twilio: TwilioSmsDeliveryService,
  unavailable: ExternalDeliveryUnavailableService,
): OtpDelivery {
  const adapter = config.getOrThrow<DeliveryAdapter>('OTP_DELIVERY_ADAPTER');
  if (adapter === DeliveryAdapter.Development) return development;
  if (adapter === DeliveryAdapter.Twilio) return twilio;
  return unavailable;
}

export function passwordResetDeliveryFactory(
  config: ConfigService<EnvironmentVariables, true>,
  development: DevelopmentDeliveryService,
  resend: ResendPasswordResetDeliveryService,
  unavailable: ExternalDeliveryUnavailableService,
): PasswordResetDelivery {
  const adapter = config.getOrThrow<DeliveryAdapter>(
    'PASSWORD_RESET_DELIVERY_ADAPTER',
  );
  if (adapter === DeliveryAdapter.Development) return development;
  if (adapter === DeliveryAdapter.Resend) return resend;
  return unavailable;
}

@Injectable()
export class DeliveryFacade {
  constructor(
    @Inject(OTP_DELIVERY) readonly otp: OtpDelivery,
    @Inject(PASSWORD_RESET_DELIVERY)
    readonly passwordReset: PasswordResetDelivery,
  ) {}
}

function deliveryFailure(): ServiceUnavailableException {
  return new ServiceUnavailableException(
    'Authentication delivery provider is unavailable',
  );
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
