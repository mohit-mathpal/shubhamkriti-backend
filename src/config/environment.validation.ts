import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MinLength,
  Max,
  Min,
  validateSync,
  type ValidationError,
} from 'class-validator';

export enum NodeEnvironment {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

export enum DeliveryAdapter {
  Disabled = 'disabled',
  Development = 'development',
  External = 'external',
  Twilio = 'twilio',
  Resend = 'resend',
}

export class EnvironmentVariables {
  @IsString() @IsNotEmpty() RAZORPAY_KEY_ID!: string;
  @IsString() @IsNotEmpty() RAZORPAY_KEY_SECRET!: string;
  @IsIn(['test']) RAZORPAY_MODE!: string;

  @IsIn(['true', 'false'])
  CLOUDINARY_RECONCILIATION_ENABLED: string = 'false';

  @Type(() => Number)
  @IsInt()
  @Min(40_000)
  @Max(300_000)
  MEDIA_REQUEST_TIMEOUT_MS: number = 60_000;

  @IsIn(['local', 'cloudinary'])
  MEDIA_STORAGE_PROVIDER: string = 'local';

  @IsOptional()
  @IsString()
  CLOUDINARY_CLOUD_NAME?: string;

  @IsOptional()
  @IsString()
  CLOUDINARY_API_KEY?: string;

  @IsOptional()
  @IsString()
  CLOUDINARY_API_SECRET?: string;

  @IsString()
  @IsNotEmpty()
  MEDIA_STORAGE_ROOT: string = './var/media';

  @IsEnum(NodeEnvironment)
  NODE_ENV!: NodeEnvironment;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65_535)
  PORT!: number;

  @IsUrl({
    protocols: ['postgresql', 'postgres'],
    require_protocol: true,
    require_tld: false,
  })
  DATABASE_URL!: string;

  @IsOptional()
  @IsUrl({
    protocols: ['postgresql', 'postgres'],
    require_protocol: true,
    require_tld: false,
  })
  DIRECT_URL?: string;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? '' : value,
  )
  @IsString()
  CORS_ORIGINS: string = '';

  @Transform(({ value }: { value: unknown }) =>
    value === undefined
      ? 'development-only-access-token-secret-change-me'
      : value,
  )
  @IsString()
  @MinLength(32)
  JWT_ACCESS_SECRET: string = 'development-only-access-token-secret-change-me';

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 'shubhamkriti-api' : value,
  )
  @IsString()
  @IsNotEmpty()
  JWT_ISSUER: string = 'shubhamkriti-api';

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 'shubhamkriti-clients' : value,
  )
  @IsString()
  @IsNotEmpty()
  JWT_AUDIENCE: string = 'shubhamkriti-clients';

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 900 : Number(value),
  )
  @IsInt()
  @Min(60)
  @Max(3_600)
  ACCESS_TOKEN_TTL_SECONDS: number = 900;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 30 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(365)
  REFRESH_TOKEN_TTL_DAYS: number = 30;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 300 : Number(value),
  )
  @IsInt()
  @Min(60)
  @Max(1_800)
  OTP_TTL_SECONDS: number = 300;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 60 : Number(value),
  )
  @IsInt()
  @Min(1)
  OTP_RESEND_COOLDOWN_SECONDS: number = 60;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 5 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(20)
  OTP_MAX_ATTEMPTS: number = 5;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 5 : Number(value),
  )
  @IsInt()
  @Min(1)
  OTP_MAX_SENDS_PER_PHONE_HOUR: number = 5;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 20 : Number(value),
  )
  @IsInt()
  @Min(1)
  OTP_MAX_SENDS_PER_IP_HOUR: number = 20;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 6 : Number(value),
  )
  @IsInt()
  @Min(6)
  @Max(10)
  OTP_LENGTH: number = 6;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? DeliveryAdapter.Development : value,
  )
  @IsEnum(DeliveryAdapter)
  OTP_DELIVERY_ADAPTER: DeliveryAdapter = DeliveryAdapter.Development;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? DeliveryAdapter.Development : value,
  )
  @IsEnum(DeliveryAdapter)
  PASSWORD_RESET_DELIVERY_ADAPTER: DeliveryAdapter =
    DeliveryAdapter.Development;

  @IsOptional()
  @IsString()
  TWILIO_ACCOUNT_SID?: string;

  @IsOptional()
  @IsString()
  TWILIO_API_KEY_SID?: string;

  @IsOptional()
  @IsString()
  TWILIO_API_KEY_SECRET?: string;

  @IsOptional()
  @IsString()
  TWILIO_FROM_NUMBER?: string;

  @IsOptional()
  @IsString()
  RESEND_API_KEY?: string;

  @IsOptional()
  @IsString()
  RESEND_FROM_EMAIL?: string;

  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  PASSWORD_RESET_URL_BASE?: string;

  @IsOptional()
  @IsUrl({ protocols: ['https'], require_protocol: true })
  CUSTOMER_PASSWORD_RESET_URL_BASE?: string;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 5_000 : Number(value),
  )
  @IsInt()
  @Min(100)
  @Max(30_000)
  DELIVERY_TIMEOUT_MS: number = 5_000;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 900 : Number(value),
  )
  @IsInt()
  @Min(60)
  @Max(86_400)
  PASSWORD_RESET_TTL_SECONDS: number = 900;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 600 : Number(value),
  )
  @IsInt()
  @Min(60)
  @Max(1_800)
  REGISTRATION_GRANT_TTL_SECONDS: number = 600;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 3 : Number(value),
  )
  @IsInt()
  @Min(2)
  @Max(10)
  ARGON2_TIME_COST: number = 3;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 65_536 : Number(value),
  )
  @IsInt()
  @Min(8_192)
  @Max(1_048_576)
  ARGON2_MEMORY_COST_KIB: number = 65_536;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 1 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(16)
  ARGON2_PARALLELISM: number = 1;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 10 : Number(value),
  )
  @IsInt()
  @Min(1)
  ADMIN_LOGIN_MAX_ATTEMPTS: number = 10;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 900 : Number(value),
  )
  @IsInt()
  @Min(60)
  ADMIN_LOGIN_WINDOW_SECONDS: number = 900;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 'development-only-auth-rate-limit-pepper' : value,
  )
  @IsString()
  @MinLength(32)
  AUTH_HASH_PEPPER: string = 'development-only-auth-rate-limit-pepper';

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined) return true;
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  INVENTORY_RESERVATION_EXPIRY_ENABLED: boolean = true;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 60 : Number(value),
  )
  @IsInt()
  @Min(1)
  INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS: number = 60;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 100 : Number(value),
  )
  @IsInt()
  @Min(1)
  INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE: number = 100;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 10 : Number(value),
  )
  @IsInt()
  @Min(1)
  INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN: number = 10;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 30 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(365)
  CART_TTL_DAYS: number = 30;

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined) return true;
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  CART_CLEANUP_ENABLED: boolean = true;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 3_600 : Number(value),
  )
  @IsInt()
  @Min(1)
  CART_CLEANUP_INTERVAL_SECONDS: number = 3_600;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 100 : Number(value),
  )
  @IsInt()
  @Min(1)
  CART_CLEANUP_BATCH_SIZE: number = 100;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 10 : Number(value),
  )
  @IsInt()
  @Min(1)
  CART_CLEANUP_MAX_BATCHES_PER_RUN: number = 10;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 10 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(1_000)
  CART_MAX_ITEM_QUANTITY: number = 10;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 15 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(1_440)
  CHECKOUT_RESERVATION_TTL_MINUTES: number = 15;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 15 : Number(value),
  )
  @IsInt()
  @Min(1)
  @Max(1_440)
  CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: number = 15;

  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined) return true;
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  ORDER_EXPIRY_ENABLED: boolean = true;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 60 : Number(value),
  )
  @IsInt()
  @Min(1)
  ORDER_EXPIRY_INTERVAL_SECONDS: number = 60;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 100 : Number(value),
  )
  @IsInt()
  @Min(1)
  ORDER_EXPIRY_BATCH_SIZE: number = 100;

  @Transform(({ value }: { value: unknown }) =>
    value === undefined ? 10 : Number(value),
  )
  @IsInt()
  @Min(1)
  ORDER_EXPIRY_MAX_BATCHES_PER_RUN: number = 10;
}

function formatValidationErrors(errors: ValidationError[]): string {
  return errors
    .flatMap((error) => Object.values(error.constraints ?? {}))
    .join('; ');
}

export function parseCorsOrigins(value: string): string[] {
  if (!value.trim()) return [];

  const configuredOrigins = value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (configuredOrigins.length === 0) {
    throw new Error('CORS_ORIGINS must contain at least one HTTP(S) origin');
  }

  return configuredOrigins.map((origin) => {
    let parsedOrigin: URL;

    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error(`CORS_ORIGINS contains an invalid URL: ${origin}`);
    }

    if (!['http:', 'https:'].includes(parsedOrigin.protocol)) {
      throw new Error(`CORS origin must use HTTP or HTTPS: ${origin}`);
    }

    if (
      parsedOrigin.username ||
      parsedOrigin.password ||
      parsedOrigin.pathname !== '/' ||
      parsedOrigin.search ||
      parsedOrigin.hash
    ) {
      throw new Error(
        `CORS value must be an origin without credentials or a path: ${origin}`,
      );
    }

    return parsedOrigin.origin;
  });
}

export function validateEnvironment(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const validatedConfig = plainToInstance(EnvironmentVariables, config);
  if (validatedConfig.NODE_ENV === NodeEnvironment.Production) {
    if (config.OTP_DELIVERY_ADAPTER === undefined) {
      validatedConfig.OTP_DELIVERY_ADAPTER = DeliveryAdapter.Disabled;
    }
    if (config.PASSWORD_RESET_DELIVERY_ADAPTER === undefined) {
      validatedConfig.PASSWORD_RESET_DELIVERY_ADAPTER =
        DeliveryAdapter.Disabled;
    }
  }
  const errors = validateSync(validatedConfig, {
    skipMissingProperties: false,
  });

  if (errors.length > 0) {
    throw new Error(
      `Environment validation failed: ${formatValidationErrors(errors)}`,
    );
  }

  if (
    !/^rzp_test_[A-Za-z0-9]+$/.test(validatedConfig.RAZORPAY_KEY_ID) ||
    validatedConfig.RAZORPAY_KEY_SECRET !==
      validatedConfig.RAZORPAY_KEY_SECRET.trim()
  )
    throw new Error('Razorpay requires valid test credentials');
  parseCorsOrigins(validatedConfig.CORS_ORIGINS);

  if (validatedConfig.MEDIA_STORAGE_PROVIDER === 'cloudinary') {
    const missing = [
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET',
    ].filter(
      (key) =>
        typeof config[key] !== 'string' || !(config[key] as string).trim(),
    );
    if (missing.length)
      throw new Error(
        `Environment validation failed: Cloudinary requires ${missing.join(', ')}`,
      );
    if (!/^[a-zA-Z0-9_-]+$/.test(validatedConfig.CLOUDINARY_CLOUD_NAME!))
      throw new Error(
        'Environment validation failed: invalid CLOUDINARY_CLOUD_NAME',
      );
  }

  if (validatedConfig.NODE_ENV === NodeEnvironment.Production) {
    if (
      !config.JWT_ACCESS_SECRET ||
      validatedConfig.JWT_ACCESS_SECRET.startsWith('development-only-')
    ) {
      throw new Error(
        'Environment validation failed: production requires a strong JWT_ACCESS_SECRET',
      );
    }
    if (
      !config.AUTH_HASH_PEPPER ||
      validatedConfig.AUTH_HASH_PEPPER.startsWith('development-only-')
    ) {
      throw new Error(
        'Environment validation failed: production requires a strong AUTH_HASH_PEPPER',
      );
    }
    if (
      validatedConfig.OTP_DELIVERY_ADAPTER !== DeliveryAdapter.Disabled &&
      validatedConfig.OTP_DELIVERY_ADAPTER !== DeliveryAdapter.Twilio
    ) {
      throw new Error(
        'Environment validation failed: production OTP delivery must be disabled or use the twilio adapter',
      );
    }
    if (
      validatedConfig.OTP_DELIVERY_ADAPTER === DeliveryAdapter.Twilio &&
      (!validatedConfig.TWILIO_ACCOUNT_SID?.match(/^AC[0-9a-f]{32}$/iu) ||
        !validatedConfig.TWILIO_API_KEY_SID?.match(/^SK[0-9a-f]{32}$/iu) ||
        !validatedConfig.TWILIO_API_KEY_SECRET ||
        !validatedConfig.TWILIO_FROM_NUMBER?.match(/^\+[1-9][0-9]{1,14}$/u))
    ) {
      throw new Error(
        'Environment validation failed: production Twilio delivery requires valid account, API key and sender configuration',
      );
    }
    if (
      validatedConfig.PASSWORD_RESET_DELIVERY_ADAPTER !==
        DeliveryAdapter.Disabled &&
      validatedConfig.PASSWORD_RESET_DELIVERY_ADAPTER !== DeliveryAdapter.Resend
    ) {
      throw new Error(
        'Environment validation failed: production password-reset delivery must be disabled or use the resend adapter',
      );
    }
    if (
      validatedConfig.PASSWORD_RESET_DELIVERY_ADAPTER ===
        DeliveryAdapter.Resend &&
      (!validatedConfig.RESEND_API_KEY ||
        !validatedConfig.RESEND_FROM_EMAIL ||
        !validatedConfig.PASSWORD_RESET_URL_BASE)
    ) {
      throw new Error(
        'Environment validation failed: production Resend delivery requires API key, sender and reset URL configuration',
      );
    }
  }

  return validatedConfig;
}
