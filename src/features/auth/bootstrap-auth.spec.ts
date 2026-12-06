import { validateBootstrapConfiguration } from './bootstrap-auth.js';

const valid = {
  DIRECT_URL: 'postgresql://postgres@localhost:5432/test',
  BOOTSTRAP_SUPER_ADMIN_EMAIL: 'owner@example.com',
  BOOTSTRAP_SUPER_ADMIN_PASSWORD: 'Strong-bootstrap-password-42!',
  BOOTSTRAP_SUPER_ADMIN_NAME: 'Owner',
};

describe('bootstrap authentication configuration', () => {
  it('accepts valid credentials and approved Argon2id settings', () => {
    expect(validateBootstrapConfiguration(valid)).toMatchObject({
      email: 'owner@example.com',
      argon2: { memoryCost: 65_536, timeCost: 3, parallelism: 1 },
    });
  });

  it.each([
    ['Short-1!', '12-128 characters'],
    [`Aa1!${'x'.repeat(125)}`, '12-128 characters'],
  ])('rejects an invalid bootstrap password', (password, message) => {
    expect(() =>
      validateBootstrapConfiguration({
        ...valid,
        BOOTSTRAP_SUPER_ADMIN_PASSWORD: password,
      }),
    ).toThrow(message);
  });

  it.each([
    ['ARGON2_MEMORY_COST_KIB', '0'],
    ['ARGON2_MEMORY_COST_KIB', 'NaN'],
    ['ARGON2_TIME_COST', '-1'],
    ['ARGON2_PARALLELISM', '0'],
  ])('rejects invalid %s', (key, value) => {
    expect(() =>
      validateBootstrapConfiguration({ ...valid, [key]: value }),
    ).toThrow();
  });

  it('fails safely when a required bootstrap value is absent', () => {
    expect(() =>
      validateBootstrapConfiguration({
        ...valid,
        BOOTSTRAP_SUPER_ADMIN_PASSWORD: undefined,
      }),
    ).toThrow('all BOOTSTRAP_SUPER_ADMIN_* variables are required');
  });
});
