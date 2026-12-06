import { ConfigService } from '@nestjs/config';
import { AdminAuthService } from './admin-auth.service.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { SessionService } from './session.service.js';
import type { AuditService } from './audit.service.js';
import type { EnvironmentVariables } from '../../config/environment.validation.js';

const context = { ipAddress: '127.0.0.1', userAgent: null, deviceInfo: null };
function fixture() {
  const config = new ConfigService({
    PASSWORD_RESET_TTL_SECONDS: 900,
    ARGON2_MEMORY_COST_KIB: 8192,
    ARGON2_TIME_COST: 2,
    ARGON2_PARALLELISM: 1,
    AUTH_TOKEN_HASH_SECRET: 'test-hash-secret-with-at-least-32-characters',
  }) as ConfigService<EnvironmentVariables, true>;
  const tokens = {
    generateOpaqueToken: vi.fn(() => 'r'.repeat(43)),
    hashOpaqueToken: (value: string) => Buffer.from(value),
    hashRateLimitValue: (value: string) => Buffer.from(value),
  } as unknown as TokenService;
  const rows: any[] = [];
  const attempts: any[] = [];
  const admin = {
    id: 'admin',
    email: 'staff@example.test',
    status: 'ACTIVE',
    passwordHash: 'old',
  };
  const tx = {
    $queryRaw: vi.fn(async () => []),
    authAttempt: {
      count: vi.fn(
        async ({ where }: any) =>
          attempts.filter(
            (a) =>
              a.kind === where.kind &&
              (!where.identifierHash ||
                a.identifierHash.equals(where.identifierHash)) &&
              (!where.ipHash || a.ipHash.equals(where.ipHash)),
          ).length,
      ),
      create: vi.fn(async ({ data }: any) => {
        attempts.push(data);
        return data;
      }),
    },
    adminUser: {
      findUnique: vi.fn(async ({ where }: any) =>
        where.email === admin.email ? admin : null,
      ),
      update: vi.fn(async ({ data }: any) => Object.assign(admin, data)),
    },
    passwordResetToken: {
      findUnique: vi.fn(
        async ({ where }: any) =>
          rows.find((r) =>
            where.tokenHash
              ? r.tokenHash.equals(where.tokenHash)
              : r.id === where.id,
          ) ?? null,
      ),
      findUniqueOrThrow: vi.fn(async ({ where }: any) =>
        rows.find((r) => r.id === where.id),
      ),
      updateMany: vi.fn(async () => {
        for (const r of rows) r.consumedAt ??= new Date();
      }),
      create: vi.fn(async ({ data }: any) => {
        const r = { ...data, id: 'reset', consumedAt: null };
        rows.push(r);
        return r;
      }),
      update: vi.fn(async ({ where, data }: any) =>
        Object.assign(
          rows.find((r) => r.id === where.id),
          data,
        ),
      ),
    },
    authSession: { updateMany: vi.fn(async () => ({ count: 2 })) },
  };
  // Models serialized transactions for unit tests; real PostgreSQL replay is
  // separately required to verify advisory/row locking and rollback semantics.
  let queue = Promise.resolve();
  const prisma = {
    ...tx,
    $transaction: (work: any) => {
      const result = queue.then(() => work(tx));
      queue = result.catch(() => {});
      return result;
    },
  } as unknown as PrismaService;
  const passwords = new PasswordService(config);
  const hash = vi.spyOn(passwords, 'hash').mockResolvedValue('new-hash');
  const delivery = { assertAvailable: vi.fn(), deliver: vi.fn(async () => {}) };
  const audit = {
    record: vi.fn(async () => {}),
    recordWith: vi.fn(async () => {}),
  };
  const service = new AdminAuthService(
    prisma,
    passwords,
    {} as SessionService,
    tokens,
    audit as unknown as AuditService,
    config,
    delivery,
  );
  const valid = () =>
    rows.push({
      id: 'valid',
      adminUserId: admin.id,
      tokenHash: Buffer.from('v'.repeat(43)),
      consumedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
  return {
    service,
    tx,
    admin,
    rows,
    hash,
    delivery,
    passwords,
    audit,
    valid,
    attempts,
  };
}
describe('Password reset security (database-free)', () => {
  it('uses identical accepted responses for valid and unknown accounts; never returns raw tokens', async () => {
    const f = fixture();
    expect(
      await f.service.forgotPassword(' STAFF@example.test ', context),
    ).toEqual({ accepted: true });
    expect(
      await f.service.forgotPassword('unknown@example.test', context),
    ).toEqual({ accepted: true });
    expect(f.delivery.deliver).toHaveBeenCalledExactlyOnceWith(
      'staff@example.test',
      'r'.repeat(43),
    );
    expect(JSON.stringify(f.audit.record.mock.calls)).not.toContain(
      'r'.repeat(43),
    );
  });
  it('invalidates earlier tokens on a repeated request', async () => {
    const f = fixture();
    f.valid();
    await f.service.forgotPassword(f.admin.email, context);
    expect(f.rows[0].consumedAt).toBeInstanceOf(Date);
    expect(f.rows.at(-1).consumedAt).toBeNull();
  });
  it.each(['staff@example.test', 'unknown@example.test'])(
    'enforces the same request threshold for %s',
    async (email) => {
      const f = fixture();
      for (let i = 0; i < 5; i++)
        await f.service.forgotPassword(email, context);
      await expect(
        f.service.forgotPassword(email, context),
      ).rejects.toMatchObject({ status: 429 });
      expect(f.attempts).toHaveLength(5);
    },
  );
  it('does not reveal account existence when delivery fails and invalidates the undelivered token', async () => {
    const f = fixture();
    f.delivery.deliver.mockRejectedValue(new Error('sensitive provider error'));
    expect(await f.service.forgotPassword(f.admin.email, context)).toEqual(
      await f.service.forgotPassword('unknown@example.test', context),
    );
    expect(f.rows[0].consumedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(f.audit.record.mock.calls)).not.toContain(
      'sensitive',
    );
  });
  it.each(['missing', 'expired', 'consumed'])(
    'rejects %s tokens before expensive hashing',
    async (state) => {
      const f = fixture();
      if (state !== 'missing') {
        f.valid();
        if (state === 'expired') f.rows[0].expiresAt = new Date(0);
        else f.rows[0].consumedAt = new Date();
      }
      await expect(
        f.service.resetPassword('v'.repeat(43), 'New-Password-123!', context),
      ).rejects.toMatchObject({ status: 401 });
      expect(f.hash).not.toHaveBeenCalled();
      expect(f.tx.adminUser.update).not.toHaveBeenCalled();
    },
  );
  it('limits confirmation attempts and leaves a different valid token usable', async () => {
    const f = fixture();
    f.valid();
    for (let i = 0; i < 10; i++)
      await expect(
        f.service.resetPassword('x'.repeat(43), 'New-Password-123!', context),
      ).rejects.toMatchObject({ status: 401 });
    await expect(
      f.service.resetPassword('x'.repeat(43), 'New-Password-123!', context),
    ).rejects.toMatchObject({ status: 429 });
    expect(f.hash).not.toHaveBeenCalled();
    await expect(
      f.service.resetPassword('v'.repeat(43), 'New-Password-123!', context),
    ).resolves.toEqual({ reset: true });
  });
  it('enforces the IP ceiling across different identifiers', async () => {
    const f = fixture();
    for (let i = 0; i < 25; i++)
      await f.service.forgotPassword(`unknown${i}@example.test`, context);
    await expect(
      f.service.forgotPassword('another@example.test', context),
    ).rejects.toMatchObject({ status: 429 });
  });
  it('rechecks validity under the row lock after hashing', async () => {
    const f = fixture();
    f.valid();
    f.hash.mockImplementation(async () => {
      f.rows[0].expiresAt = new Date(0);
      return 'hash';
    });
    await expect(
      f.service.resetPassword('v'.repeat(43), 'New-Password-123!', context),
    ).rejects.toMatchObject({ status: 401 });
    expect(f.tx.adminUser.update).not.toHaveBeenCalled();
  });
  it('concurrent confirmations consume once, revoke sessions, and reject reuse', async () => {
    const f = fixture();
    f.valid();
    const results = await Promise.allSettled([
      f.service.resetPassword('v'.repeat(43), 'New-Password-123!', context),
      f.service.resetPassword('v'.repeat(43), 'Other-Password-123!', context),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(f.tx.adminUser.update).toHaveBeenCalledTimes(1);
    expect(f.tx.authSession.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { adminUserId: 'admin', revokedAt: null },
      }),
    );
    f.hash.mockClear();
    await expect(
      f.service.resetPassword('v'.repeat(43), 'New-Password-123!', context),
    ).rejects.toMatchObject({ status: 401 });
    expect(f.hash).not.toHaveBeenCalled();
  });
  it('updates an actual Argon2 hash: old password fails and new password succeeds', async () => {
    const f = fixture();
    f.valid();
    f.hash.mockRestore();
    f.admin.passwordHash = await f.passwords.hash('Old-Password-123!');
    await f.service.resetPassword('v'.repeat(43), 'New-Password-123!', context);
    expect(
      await f.passwords.verify(f.admin.passwordHash, 'Old-Password-123!'),
    ).toBe(false);
    expect(
      await f.passwords.verify(f.admin.passwordHash, 'New-Password-123!'),
    ).toBe(true);
  });
});
