import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

const values: Record<string, unknown> = {
  JWT_ACCESS_SECRET: 'unit-test-access-secret-at-least-32-characters',
  JWT_ISSUER: 'unit-test-issuer',
  JWT_AUDIENCE: 'unit-test-audience',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  AUTH_HASH_PEPPER: 'unit-test-auth-pepper-at-least-32-characters',
  ARGON2_MEMORY_COST_KIB: 8_192,
  ARGON2_TIME_COST: 2,
  ARGON2_PARALLELISM: 1,
};

const config = {
  getOrThrow: vi.fn((key: string) => {
    if (!(key in values)) throw new Error(`Missing unit test config ${key}`);
    return values[key];
  }),
} as unknown as ConfigService<EnvironmentVariables, true>;

describe('TokenService', () => {
  const tokens = new TokenService(config);

  afterEach(() => vi.useRealTimers());

  it('creates and verifies a scoped access JWT', () => {
    const token = tokens.createAccessToken({
      subjectId: '4ee550bf-942c-45b5-b1c6-432469d15873',
      subjectType: 'ADMIN',
      sessionId: 'd0280346-4067-44f8-b5e7-ded70d2e9a99',
    });
    expect(tokens.verifyAccessToken(token)).toMatchObject({
      sub: '4ee550bf-942c-45b5-b1c6-432469d15873',
      subjectType: 'ADMIN',
      sid: 'd0280346-4067-44f8-b5e7-ded70d2e9a99',
      iss: 'unit-test-issuer',
      aud: 'unit-test-audience',
    });
  });

  it('rejects tampered and expired access JWTs', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00.000Z'));
    const token = tokens.createAccessToken({
      subjectId: 'b83d6a1e-e23a-4216-90bb-cac1fc5513bd',
      subjectType: 'CUSTOMER',
      sessionId: '34a9009a-d66d-405c-9fdf-6b7ac468038e',
    });
    expect(() => tokens.verifyAccessToken(`${token.slice(0, -1)}x`)).toThrow(
      'Invalid token',
    );
    vi.advanceTimersByTime(901_000);
    expect(() => tokens.verifyAccessToken(token)).toThrow('Invalid token');
  });

  it('generates 256-bit opaque values and deterministic non-plaintext hashes', () => {
    const first = tokens.generateOpaqueToken();
    const second = tokens.generateOpaqueToken();
    expect(first).toHaveLength(43);
    expect(second).not.toBe(first);
    expect(tokens.hashOpaqueToken(first)).toHaveLength(32);
    expect(Buffer.from(tokens.hashOpaqueToken(first))).toEqual(
      Buffer.from(tokens.hashOpaqueToken(first)),
    );
    expect(
      Buffer.from(tokens.hashOpaqueToken(first)).toString('utf8'),
    ).not.toBe(first);
  });
});

describe('PasswordService', () => {
  const passwords = new PasswordService(config);

  it('stores and verifies passwords with Argon2id', async () => {
    const plaintext = 'Strong-unit-password-42!';
    const hash = await passwords.hash(plaintext);
    expect(hash).toMatch(/^\$argon2id\$/u);
    expect(hash).not.toContain(plaintext);
    await expect(passwords.verify(hash, plaintext)).resolves.toBe(true);
    await expect(
      passwords.verify(hash, 'Incorrect-password-42!'),
    ).resolves.toBe(false);
  });

  it('rejects passwords that do not meet policy', async () => {
    await expect(passwords.hash('weak-password')).rejects.toThrow(
      'Password must be 12-128 characters',
    );
  });
});
