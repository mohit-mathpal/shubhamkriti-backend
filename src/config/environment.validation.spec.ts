import 'reflect-metadata';
import {
  parseCorsOrigins,
  validateEnvironment,
} from './environment.validation.js';

const validEnvironment = {
  RAZORPAY_MODE: 'test',
  RAZORPAY_KEY_ID: 'rzp_test_fixture',
  RAZORPAY_KEY_SECRET: 'fixture-secret',
  NODE_ENV: 'test',
  PORT: '4000',
  DATABASE_URL:
    'postgresql://test_user:test_password@pooler.example.com/test_database?sslmode=require',
};

const productionEnvironment = {
  ...validEnvironment,
  NODE_ENV: 'production',
  JWT_ACCESS_SECRET: 'production-access-secret-at-least-32-characters',
  AUTH_HASH_PEPPER: 'production-auth-pepper-at-least-32-characters',
};

const productionEmailEnvironment = {
  ...productionEnvironment,
  PASSWORD_RESET_DELIVERY_ADAPTER: 'resend',
  RESEND_API_KEY: 're_test_key',
  RESEND_FROM_EMAIL: 'Security <security@example.com>',
  PASSWORD_RESET_URL_BASE: 'https://admin.example.com/reset-password',
};

describe('validateEnvironment', () => {
  it('allows an omitted or blank CORS allowlist', () => {
    expect(validateEnvironment(validEnvironment).CORS_ORIGINS).toBe('');
    expect(
      parseCorsOrigins(
        validateEnvironment({ ...validEnvironment, CORS_ORIGINS: '  ' })
          .CORS_ORIGINS,
      ),
    ).toEqual([]);
  });

  it('preserves explicit origins and rejects a wildcard', () => {
    const origins = 'http://localhost:3002, https://shop.example.com';
    expect(
      parseCorsOrigins(
        validateEnvironment({ ...validEnvironment, CORS_ORIGINS: origins })
          .CORS_ORIGINS,
      ),
    ).toEqual(['http://localhost:3002', 'https://shop.example.com']);
    expect(() =>
      validateEnvironment({ ...validEnvironment, CORS_ORIGINS: '*' }),
    ).toThrow('CORS_ORIGINS');
  });

  it('keeps local as the default provider and rejects unsupported providers', () => {
    expect(validateEnvironment(validEnvironment).MEDIA_STORAGE_PROVIDER).toBe(
      'local',
    );
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        MEDIA_STORAGE_PROVIDER: 'unknown',
      }),
    ).toThrow('MEDIA_STORAGE_PROVIDER');
  });
  it.each([
    'CLOUDINARY_CLOUD_NAME',
    'CLOUDINARY_API_KEY',
    'CLOUDINARY_API_SECRET',
  ])(
    'requires %s when Cloudinary is selected without printing credential values',
    (missing) => {
      const config = {
        ...validEnvironment,
        MEDIA_STORAGE_PROVIDER: 'cloudinary',
        CLOUDINARY_CLOUD_NAME: 'test-cloud',
        CLOUDINARY_API_KEY: '123456789',
        CLOUDINARY_API_SECRET: 'private-secret',
        [missing]: ' ',
      };
      expect(() => validateEnvironment(config)).toThrow(missing);
      try {
        validateEnvironment(config);
      } catch (error) {
        expect(String(error)).not.toContain('private-secret');
      }
    },
  );
  it('accepts complete Cloudinary configuration and rejects an unsafe cloud name', () => {
    const config = {
      ...validEnvironment,
      MEDIA_STORAGE_PROVIDER: 'cloudinary',
      CLOUDINARY_CLOUD_NAME: 'test-cloud',
      CLOUDINARY_API_KEY: '123456789',
      CLOUDINARY_API_SECRET: 'private-secret',
    };
    expect(validateEnvironment(config).MEDIA_STORAGE_PROVIDER).toBe(
      'cloudinary',
    );
    expect(() =>
      validateEnvironment({ ...config, CLOUDINARY_CLOUD_NAME: '../other' }),
    ).toThrow('CLOUDINARY_CLOUD_NAME');
  });
  it('keeps local as the default and supports Cloudinary only with complete backend credentials', () => {
    expect(validateEnvironment(validEnvironment).MEDIA_STORAGE_PROVIDER).toBe(
      'local',
    );
    const cloud = {
      ...validEnvironment,
      MEDIA_STORAGE_PROVIDER: 'cloudinary',
      CLOUDINARY_CLOUD_NAME: 'jewellery-images',
      CLOUDINARY_API_KEY: 'key',
      CLOUDINARY_API_SECRET: 'secret',
    };
    expect(validateEnvironment(cloud).MEDIA_STORAGE_PROVIDER).toBe(
      'cloudinary',
    );
    for (const key of [
      'CLOUDINARY_CLOUD_NAME',
      'CLOUDINARY_API_KEY',
      'CLOUDINARY_API_SECRET',
    ]) {
      expect(() => validateEnvironment({ ...cloud, [key]: ' ' })).toThrow(key);
    }
    expect(() =>
      validateEnvironment({ ...cloud, CLOUDINARY_CLOUD_NAME: '../other' }),
    ).toThrow('CLOUDINARY_CLOUD_NAME');
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        MEDIA_STORAGE_PROVIDER: 'unknown',
      }),
    ).toThrow('MEDIA_STORAGE_PROVIDER');
  });
  it('accepts a PostgreSQL DATABASE_URL when DIRECT_URL is omitted', () => {
    const environment = validateEnvironment(validEnvironment);

    expect(environment.DATABASE_URL).toBe(validEnvironment.DATABASE_URL);
    expect(environment.DIRECT_URL).toBeUndefined();
  });

  it('accepts an optional PostgreSQL DIRECT_URL', () => {
    const directUrl =
      'postgresql://test_user:test_password@direct.example.com/test_database?sslmode=require';

    const environment = validateEnvironment({
      ...validEnvironment,
      DIRECT_URL: directUrl,
    });

    expect(environment.DIRECT_URL).toBe(directUrl);
  });

  it('rejects a non-PostgreSQL DATABASE_URL', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        DATABASE_URL: 'mysql://test_user:test_password@example.com/database',
      }),
    ).toThrow('DATABASE_URL must be a URL address');
  });

  it('rejects a non-PostgreSQL DIRECT_URL when supplied', () => {
    expect(() =>
      validateEnvironment({
        ...validEnvironment,
        DIRECT_URL: 'mysql://test_user:test_password@example.com/database',
      }),
    ).toThrow('DIRECT_URL must be a URL address');
  });

  it('uses conservative inventory expiry defaults', () => {
    const environment = validateEnvironment(validEnvironment);

    expect(environment).toMatchObject({
      INVENTORY_RESERVATION_EXPIRY_ENABLED: true,
      INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS: 60,
      INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE: 100,
      INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN: 10,
      CART_TTL_DAYS: 30,
      CART_MAX_ITEM_QUANTITY: 10,
      CART_CLEANUP_ENABLED: true,
      CART_CLEANUP_INTERVAL_SECONDS: 3_600,
      CART_CLEANUP_BATCH_SIZE: 100,
      CART_CLEANUP_MAX_BATCHES_PER_RUN: 10,
      CHECKOUT_RESERVATION_TTL_MINUTES: 15,
      CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: 15,
      ORDER_EXPIRY_ENABLED: true,
      ORDER_EXPIRY_INTERVAL_SECONDS: 60,
      ORDER_EXPIRY_BATCH_SIZE: 100,
      ORDER_EXPIRY_MAX_BATCHES_PER_RUN: 10,
    });
  });

  it('parses explicit cart configuration', () => {
    const environment = validateEnvironment({
      ...validEnvironment,
      CART_TTL_DAYS: '14',
      CART_MAX_ITEM_QUANTITY: '5',
      CART_CLEANUP_ENABLED: 'false',
      CART_CLEANUP_INTERVAL_SECONDS: '120',
      CART_CLEANUP_BATCH_SIZE: '25',
      CART_CLEANUP_MAX_BATCHES_PER_RUN: '2',
    });

    expect(environment).toMatchObject({
      CART_TTL_DAYS: 14,
      CART_MAX_ITEM_QUANTITY: 5,
      CART_CLEANUP_ENABLED: false,
      CART_CLEANUP_INTERVAL_SECONDS: 120,
      CART_CLEANUP_BATCH_SIZE: 25,
      CART_CLEANUP_MAX_BATCHES_PER_RUN: 2,
    });
  });

  it('parses explicit inventory expiry configuration', () => {
    const environment = validateEnvironment({
      ...validEnvironment,
      INVENTORY_RESERVATION_EXPIRY_ENABLED: 'false',
      INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS: '15',
      INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE: '20',
      INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN: '3',
    });

    expect(environment).toMatchObject({
      INVENTORY_RESERVATION_EXPIRY_ENABLED: false,
      INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS: 15,
      INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE: 20,
      INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN: 3,
    });
  });

  it('parses explicit checkout reservation configuration', () => {
    const environment = validateEnvironment({
      ...validEnvironment,
      CHECKOUT_RESERVATION_TTL_MINUTES: '30',
    });

    expect(environment.CHECKOUT_RESERVATION_TTL_MINUTES).toBe(30);
  });

  it.each([
    ['INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS', '0'],
    ['INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE', '-1'],
    ['INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN', '1.5'],
    ['INVENTORY_RESERVATION_EXPIRY_ENABLED', 'yes'],
    ['CART_TTL_DAYS', '0'],
    ['CART_MAX_ITEM_QUANTITY', '1.5'],
    ['CART_CLEANUP_ENABLED', 'yes'],
    ['CART_CLEANUP_INTERVAL_SECONDS', '0'],
    ['CART_CLEANUP_BATCH_SIZE', '-1'],
    ['CART_CLEANUP_MAX_BATCHES_PER_RUN', '0'],
    ['CHECKOUT_RESERVATION_TTL_MINUTES', '0'],
    ['CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES', '0'],
    ['ORDER_EXPIRY_ENABLED', 'yes'],
    ['ORDER_EXPIRY_INTERVAL_SECONDS', '0'],
    ['ORDER_EXPIRY_BATCH_SIZE', '-1'],
    ['ORDER_EXPIRY_MAX_BATCHES_PER_RUN', '1.5'],
    ['ARGON2_MEMORY_COST_KIB', '8191'],
    ['ARGON2_MEMORY_COST_KIB', 'NaN'],
    ['ARGON2_TIME_COST', '0'],
    ['ARGON2_TIME_COST', '-1'],
    ['ARGON2_PARALLELISM', '0'],
  ])('rejects invalid %s', (key, value) => {
    expect(() =>
      validateEnvironment({ ...validEnvironment, [key]: value }),
    ).toThrow('Environment validation failed');
  });

  it('defaults to disabled phone OTP in production without Twilio settings', () => {
    expect(validateEnvironment(productionEmailEnvironment)).toMatchObject({
      OTP_DELIVERY_ADAPTER: 'disabled',
      PASSWORD_RESET_DELIVERY_ADAPTER: 'resend',
    });
    expect(
      validateEnvironment({
        ...productionEmailEnvironment,
        OTP_DELIVERY_ADAPTER: 'disabled',
      }).OTP_DELIVERY_ADAPTER,
    ).toBe('disabled');
  });

  it.each(['development', 'external'])(
    'rejects the %s OTP adapter in production',
    (adapter) => {
      expect(() =>
        validateEnvironment({
          ...productionEmailEnvironment,
          OTP_DELIVERY_ADAPTER: adapter,
        }),
      ).toThrow(
        'production OTP delivery must be disabled or use the twilio adapter',
      );
    },
  );

  it('defaults to disabled email delivery in production without Resend settings', () => {
    expect(validateEnvironment(productionEnvironment)).toMatchObject({
      OTP_DELIVERY_ADAPTER: 'disabled',
      PASSWORD_RESET_DELIVERY_ADAPTER: 'disabled',
    });
    expect(
      validateEnvironment({
        ...productionEnvironment,
        PASSWORD_RESET_DELIVERY_ADAPTER: 'disabled',
      }).PASSWORD_RESET_DELIVERY_ADAPTER,
    ).toBe('disabled');
  });

  it('requires Resend settings when production recovery email is enabled', () => {
    expect(() =>
      validateEnvironment({
        ...productionEmailEnvironment,
        PASSWORD_RESET_DELIVERY_ADAPTER: 'external',
      }),
    ).toThrow(
      'production password-reset delivery must be disabled or use the resend adapter',
    );
    expect(() =>
      validateEnvironment({
        ...productionEmailEnvironment,
        RESEND_API_KEY: undefined,
      }),
    ).toThrow('production Resend delivery requires');
  });

  it('requires complete Twilio settings when production phone OTP is enabled', () => {
    const production = {
      ...productionEmailEnvironment,
      OTP_DELIVERY_ADAPTER: 'twilio',
      TWILIO_ACCOUNT_SID: `AC${'a'.repeat(32)}`,
      TWILIO_API_KEY_SID: `SK${'b'.repeat(32)}`,
      TWILIO_API_KEY_SECRET: 'twilio-api-secret',
      TWILIO_FROM_NUMBER: '+15551234567',
    };
    expect(validateEnvironment(production)).toMatchObject({
      OTP_DELIVERY_ADAPTER: 'twilio',
      PASSWORD_RESET_DELIVERY_ADAPTER: 'resend',
    });
    expect(() =>
      validateEnvironment({ ...production, TWILIO_API_KEY_SECRET: undefined }),
    ).toThrow('production Twilio delivery requires');
  });
});
