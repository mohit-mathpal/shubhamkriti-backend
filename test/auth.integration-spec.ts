import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Client } from 'pg';
import { EnvironmentVariables } from '../src/config/environment.validation.js';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { AdminAuthService } from '../src/features/auth/admin-auth.service.js';
import { AdminUsersService } from '../src/features/auth/admin-users.service.js';
import { AccessGuardService } from '../src/features/auth/auth.guards.js';
import { AuditService } from '../src/features/auth/audit.service.js';
import { CustomerAuthService } from '../src/features/auth/customer-auth.service.js';
import { DevelopmentDeliveryService } from '../src/features/auth/delivery.service.js';
import { OtpService } from '../src/features/auth/otp.service.js';
import { PasswordService } from '../src/features/auth/password.service.js';
import { RegistrationGrantService } from '../src/features/auth/registration-grant.service.js';
import {
  PERMISSIONS,
  ROLE_PERMISSION_MAP,
} from '../src/features/auth/rbac.constants.js';
import { syncRbacDefinitions } from '../src/features/auth/rbac-seed.js';
import { SessionService } from '../src/features/auth/session.service.js';
import { TokenService } from '../src/features/auth/token.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

let adminClient: Client;
let databaseClient: Client;
let prisma: PrismaClient;
let passwords: PasswordService;
let sessions: SessionService;
let adminAuth: AdminAuthService;
let customerAuth: CustomerAuthService;
let adminUsers: AdminUsersService;
let otp: OtpService;
let delivery: DevelopmentDeliveryService;
let access: AccessGuardService;
let tokens: TokenService;
let databaseName: string;

const context = {
  ipAddress: '127.0.0.1',
  userAgent: 'auth-integration-test',
  deviceInfo: 'test-runner',
};

const configuration: Record<string, unknown> = {
  JWT_ACCESS_SECRET: 'test-access-secret-that-is-at-least-32-characters',
  JWT_ISSUER: 'test-issuer',
  JWT_AUDIENCE: 'test-audience',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_DAYS: 30,
  AUTH_HASH_PEPPER: 'test-auth-pepper-that-is-at-least-32-characters',
  ARGON2_MEMORY_COST_KIB: 8_192,
  ARGON2_TIME_COST: 2,
  ARGON2_PARALLELISM: 1,
  OTP_TTL_SECONDS: 300,
  OTP_RESEND_COOLDOWN_SECONDS: 60,
  OTP_MAX_ATTEMPTS: 5,
  OTP_MAX_SENDS_PER_PHONE_HOUR: 5,
  OTP_MAX_SENDS_PER_IP_HOUR: 20,
  OTP_LENGTH: 6,
  ADMIN_LOGIN_WINDOW_SECONDS: 900,
  ADMIN_LOGIN_MAX_ATTEMPTS: 10,
  PASSWORD_RESET_TTL_SECONDS: 900,
  REGISTRATION_GRANT_TTL_SECONDS: 600,
};
const config = {
  getOrThrow: vi.fn((key: string) => {
    if (!(key in configuration)) throw new Error(`Missing test config ${key}`);
    return configuration[key];
  }),
} as unknown as ConfigService<EnvironmentVariables, true>;

function localAdminUrl(): URL {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value) throw new Error('TEST_POSTGRES_ADMIN_URL is required');
  const url = new URL(value);
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)) {
    throw new Error(
      'Authentication integration tests refuse non-loopback databases',
    );
  }
  return url;
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z0-9_]+$/u.test(value)) throw new Error('Unsafe database name');
  return `"${value}"`;
}

async function applyMigrations(client: Client): Promise<void> {
  const root = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const entry of entries) {
    const sql = await readFile(new URL(`${entry}/migration.sql`, root), 'utf8');
    await client.query(sql);
  }
}

async function createAdmin(
  email: string,
  status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED' = 'ACTIVE',
) {
  const password = 'Strong-test-password-42!';
  const admin = await prisma.adminUser.create({
    data: {
      email,
      name: 'Test Admin',
      status,
      passwordHash: await passwords.hash(password),
      roles: { create: { role: { connect: { code: 'ADMIN' } } } },
    },
  });
  return { admin, password };
}

async function assignRole(adminUserId: string, code: string): Promise<void> {
  const role = await prisma.role.findUniqueOrThrow({ where: { code } });
  await prisma.adminUserRole.upsert({
    where: { adminUserId_roleId: { adminUserId, roleId: role.id } },
    create: { adminUserId, roleId: role.id },
    update: {},
  });
}

async function createPermissionRole(
  code: string,
  adminUserId: string,
  permissionCodes: string[],
): Promise<void> {
  const role = await prisma.role.create({
    data: { code, name: code, isSystem: false },
  });
  const permissions = await prisma.permission.findMany({
    where: { code: { in: permissionCodes } },
  });
  await prisma.rolePermission.createMany({
    data: permissions.map((permission) => ({
      roleId: role.id,
      permissionId: permission.id,
    })),
  });
  await prisma.adminUserRole.create({
    data: { adminUserId, roleId: role.id },
  });
}

async function issueRegistrationGrant(phoneNumber: string): Promise<string> {
  await customerAuth.requestOtp(phoneNumber, 'REGISTER', context);
  const verified = await customerAuth.verifyOtp(
    phoneNumber,
    delivery.takeOtp(phoneNumber)!,
    'REGISTER',
    context,
  );
  if (
    !('registrationGrant' in verified) ||
    typeof verified.registrationGrant !== 'string'
  ) {
    throw new Error('Expected a registration grant');
  }
  return verified.registrationGrant;
}

beforeAll(async () => {
  const adminUrl = localAdminUrl();
  databaseName = `shubhamkriti_auth_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  await adminClient.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
  const databaseUrl = new URL(adminUrl.toString());
  databaseUrl.pathname = `/${databaseName}`;
  databaseClient = new Client({ connectionString: databaseUrl.toString() });
  await databaseClient.connect();
  await applyMigrations(databaseClient);
  prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl.toString() }),
    // Exercise the same acquisition/execution budgets as PrismaService. The
    // adapter defaults to 2s, which is not the running Backend configuration.
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
  });
  await prisma.$connect();

  const prismaService = prisma as unknown as PrismaService;
  tokens = new TokenService(config);
  passwords = new PasswordService(config);
  const audit = new AuditService(prismaService);
  sessions = new SessionService(prismaService, tokens, audit, config);
  access = new AccessGuardService(prismaService, tokens);
  delivery = new DevelopmentDeliveryService();
  otp = new OtpService(
    prismaService,
    passwords,
    tokens,
    audit,
    config,
    delivery,
  );
  adminAuth = new AdminAuthService(
    prismaService,
    passwords,
    sessions,
    tokens,
    audit,
    config,
    delivery,
  );
  const registrationGrants = new RegistrationGrantService(
    prismaService,
    tokens,
    config,
  );
  customerAuth = new CustomerAuthService(
    prismaService,
    otp,
    registrationGrants,
    sessions,
    audit,
  );
  adminUsers = new AdminUsersService(prismaService, passwords, audit);
  await syncRbacDefinitions(prisma);
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await databaseClient?.end();
  if (adminClient && databaseName) {
    await adminClient.query(
      `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`,
    );
  }
  await adminClient?.end();
});

describe('admin authentication and sessions', () => {
  it('authenticates only the correct password for an active account', async () => {
    const { admin, password } = await createAdmin('login@example.com');
    await expect(
      adminAuth.login(admin.email, 'Incorrect-password-42!', context),
    ).rejects.toThrow('Invalid authentication credentials');
    await expect(
      adminAuth.login('unknown@example.com', password, context),
    ).rejects.toThrow('Invalid authentication credentials');
    const result = await adminAuth.login(
      `  ${admin.email.toUpperCase()} `,
      password,
      context,
    );
    expect(result.accessToken.split('.')).toHaveLength(3);
    expect(result.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(
      await prisma.authSession.count({ where: { adminUserId: admin.id } }),
    ).toBe(1);
  });

  it.each(['INACTIVE', 'BLOCKED'] as const)(
    'rejects a %s administrator',
    async (status) => {
      const { admin, password } = await createAdmin(
        `${status.toLowerCase()}@example.com`,
        status,
      );
      await expect(
        adminAuth.login(admin.email, password, context),
      ).rejects.toThrow('Invalid authentication credentials');
    },
  );

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const { admin, password } = await createAdmin('rotation@example.com');
    const first = await adminAuth.login(admin.email, password, context);
    const second = await adminAuth.refresh(first.refreshToken, context);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    await expect(
      adminAuth.refresh(first.refreshToken, context),
    ).rejects.toThrow('Refresh token reuse detected');
    await expect(
      adminAuth.refresh(second.refreshToken, context),
    ).rejects.toThrow('Invalid authentication credentials');
  });

  it('allows exactly one concurrent refresh rotation', async () => {
    const { admin, password } = await createAdmin(
      'concurrent-refresh@example.com',
    );
    const first = await adminAuth.login(admin.email, password, context);
    const outcomes = await Promise.allSettled([
      adminAuth.refresh(first.refreshToken, context),
      adminAuth.refresh(first.refreshToken, context),
    ]);
    expect(
      outcomes.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      outcomes.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('changes and resets passwords while revoking sessions', async () => {
    const { admin, password } = await createAdmin('passwords@example.com');
    const login = await adminAuth.login(admin.email, password, context);
    const session = await prisma.authSession.findUniqueOrThrow({
      where: { sessionIdentifier: login.sessionId },
    });
    await adminAuth.changePassword(
      {
        subjectId: admin.id,
        subjectType: 'ADMIN',
        sessionId: session.id,
        permissions: new Set(),
      },
      password,
      'Changed-test-password-42!',
      context,
    );
    await adminAuth.forgotPassword(admin.email, context);
    const resetToken = delivery.takeResetToken(admin.email)!;
    await adminAuth.resetPassword(
      resetToken,
      'Reset-test-password-42!',
      context,
    );
    await expect(
      adminAuth.resetPassword(resetToken, 'Another-test-password-42!', context),
    ).rejects.toThrow('Reset token is invalid or expired');
    expect(
      await prisma.authSession.count({
        where: { adminUserId: admin.id, revokedAt: null },
      }),
    ).toBe(0);
  });

  it('rejects expired password reset tokens', async () => {
    const { admin } = await createAdmin('expired-reset@example.com');
    await adminAuth.forgotPassword(admin.email, context);
    const resetToken = delivery.takeResetToken(admin.email)!;
    const createdAt = new Date(Date.now() - 10 * 60_000);
    await prisma.passwordResetToken.updateMany({
      where: { adminUserId: admin.id, consumedAt: null },
      data: { createdAt, expiresAt: new Date(createdAt.getTime() + 60_000) },
    });
    await expect(
      adminAuth.resetPassword(resetToken, 'Another-test-password-42!', context),
    ).rejects.toThrow('Reset token is invalid or expired');
  });

  it('lists and revokes individual and all administrator sessions', async () => {
    const { admin, password } = await createAdmin('sessions@example.com');
    const first = await adminAuth.login(admin.email, password, context);
    await adminAuth.login(admin.email, password, {
      ...context,
      deviceInfo: 'second-device',
    });
    const subject = { subjectId: admin.id, subjectType: 'ADMIN' as const };
    expect(await sessions.list(subject)).toHaveLength(2);
    await sessions.revokeByIdentifier(first.sessionId, subject, context);
    expect(await sessions.list(subject)).toHaveLength(1);
    expect(await sessions.revokeAll(subject, context)).toBe(1);
    expect(await sessions.list(subject)).toHaveLength(0);
  });

  it('enforces the configured administrator login attempt limit', async () => {
    const { admin, password } = await createAdmin('limited-login@example.com');
    const limitedContext = { ...context, ipAddress: '127.0.0.77' };
    await prisma.authAttempt.createMany({
      data: Array.from({ length: 10 }, () => ({
        kind: 'ADMIN_LOGIN',
        identifierHash: tokens.hashRateLimitValue(admin.email),
        ipHash: tokens.hashRateLimitValue(limitedContext.ipAddress),
        succeeded: false,
      })),
    });
    await expect(
      adminAuth.login(admin.email, password, limitedContext),
    ).rejects.toThrow('Authentication attempt limit exceeded');
  });
});

describe('Prisma connection timezone (disposable PostgreSQL only)', () => {
  function serviceFor(timezone: string) {
    const url = localAdminUrl();
    url.pathname = `/${databaseName}`;
    url.searchParams.set('options', `-c timezone=${timezone}`);
    return new PrismaService(
      new ConfigService({ DATABASE_URL: url.href }) as ConfigService<
        EnvironmentVariables,
        true
      >,
    );
  }

  it('accepts UTC and reads the database-generated clock without a shift', async () => {
    const service = serviceFor('UTC');
    try {
      await service.onModuleInit();
      const [row] = await service.$queryRaw<Array<{ current: Date }>>`
        SELECT CURRENT_TIMESTAMP AS current
      `;
      expect(Math.abs(row.current.getTime() - Date.now())).toBeLessThan(5000);
    } finally {
      await service.onModuleDestroy();
    }
  });

  it('rejects a non-UTC PostgreSQL session before application startup', async () => {
    const service = serviceFor('Asia/Calcutta');
    try {
      await expect(service.onModuleInit()).rejects.toThrow(
        'timezone must be UTC',
      );
    } finally {
      await service.onModuleDestroy();
    }
  });
});

describe('password reset concurrency and rollback (disposable PostgreSQL only)', () => {
  it('rolls back the entire reset when PostgreSQL rejects audit insertion', async () => {
    const { admin } = await createAdmin('database-audit-reset@example.com');
    const isolatedContext = { ...context, ipAddress: '127.0.0.87' };
    await adminAuth.login(
      admin.email,
      'Strong-test-password-42!',
      isolatedContext,
    );
    await adminAuth.forgotPassword(admin.email, isolatedContext);
    const token = delivery.takeResetToken(admin.email)!;
    const original = await prisma.adminUser.findUniqueOrThrow({
      where: { id: admin.id },
    });
    // Failure injection exists only in this suite's freshly created database.
    await databaseClient.query(`
      CREATE FUNCTION go2_reject_reset_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."eventType" = 'PASSWORD_RESET_SUCCEEDED' THEN
          RAISE EXCEPTION 'GO2 injected PostgreSQL audit failure';
        END IF;
        RETURN NEW;
      END; $$;
      CREATE TRIGGER go2_reject_reset_audit BEFORE INSERT ON "AuthAuditEvent"
      FOR EACH ROW EXECUTE FUNCTION go2_reject_reset_audit();
    `);
    try {
      await expect(
        adminAuth.resetPassword(
          token,
          'Database-reset-password-42!',
          isolatedContext,
        ),
      ).rejects.toThrow();
      expect(
        (await prisma.adminUser.findUniqueOrThrow({ where: { id: admin.id } }))
          .passwordHash,
      ).toBe(original.passwordHash);
      expect(
        (
          await prisma.passwordResetToken.findUniqueOrThrow({
            where: { tokenHash: tokens.hashOpaqueToken(token) },
          })
        ).consumedAt,
      ).toBeNull();
      expect(
        await prisma.authSession.count({
          where: { adminUserId: admin.id, revokedAt: null },
        }),
      ).toBe(1);
      expect(
        await prisma.authAuditEvent.count({
          where: {
            actorAdminUserId: admin.id,
            eventType: 'PASSWORD_RESET_SUCCEEDED',
          },
        }),
      ).toBe(0);
    } finally {
      await databaseClient.query(
        'DROP TRIGGER go2_reject_reset_audit ON "AuthAuditEvent"; DROP FUNCTION go2_reject_reset_audit();',
      );
    }
    await expect(
      adminAuth.resetPassword(
        token,
        'Database-reset-password-42!',
        isolatedContext,
      ),
    ).resolves.toEqual({ reset: true });
    expect(
      await prisma.authSession.count({
        where: { adminUserId: admin.id, revokedAt: null },
      }),
    ).toBe(0);
  });
  it('serializes concurrent token issuance and retains only one usable token', async () => {
    const { admin } = await createAdmin(
      'concurrent-reset-issuance@example.com',
    );
    const isolatedContext = { ...context, ipAddress: '127.0.0.85' };
    await Promise.all(
      Array.from({ length: 4 }, () =>
        adminAuth.forgotPassword(admin.email, isolatedContext),
      ),
    );
    expect(
      await prisma.passwordResetToken.count({
        where: { adminUserId: admin.id, consumedAt: null },
      }),
    ).toBe(1);
    expect(
      await prisma.passwordResetToken.count({
        where: { adminUserId: admin.id },
      }),
    ).toBe(4);
  });
  it('rejects invalid and expired tokens before hashing against PostgreSQL', async () => {
    const { admin } = await createAdmin('prehash-reset@example.com');
    const isolatedContext = { ...context, ipAddress: '127.0.0.86' };
    await adminAuth.forgotPassword(admin.email, isolatedContext);
    const token = delivery.takeResetToken(admin.email)!;
    await prisma.passwordResetToken.updateMany({
      where: { adminUserId: admin.id },
      data: {
        createdAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() - 1000),
      },
    });
    const hashing = vi.spyOn(passwords, 'hash');
    try {
      for (const value of [tokens.generateOpaqueToken(), token]) {
        await expect(
          adminAuth.resetPassword(
            value,
            'Prehash-reset-password-42!',
            isolatedContext,
          ),
        ).rejects.toMatchObject({ status: 401 });
      }
      expect(hashing).not.toHaveBeenCalled();
    } finally {
      hashing.mockRestore();
    }
  });
  it.each(['known', 'unknown'])(
    'enforces the request threshold across service instances for %s accounts',
    async (kind) => {
      const email = `reset-limit-${kind}@example.com`;
      if (kind === 'known') await createAdmin(email);
      const isolatedContext = {
        ...context,
        ipAddress: kind === 'known' ? '127.0.0.81' : '127.0.0.82',
      };
      const second = new AdminAuthService(
        prisma as PrismaService,
        passwords,
        sessions,
        tokens,
        new AuditService(prisma as PrismaService),
        config,
        delivery,
      );
      const results = await Promise.allSettled(
        Array.from({ length: 10 }, (_, i) =>
          (i % 2 ? second : adminAuth).forgotPassword(email, isolatedContext),
        ),
      );
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(5);
      for (const result of results) {
        if (result.status === 'fulfilled')
          expect(result.value).toEqual({ accepted: true });
        else {
          // Surface the actual database failure if this concurrency fixture
          // fails, rather than hiding its code inside a matcher difference.
          if (result.reason?.status !== 429) throw result.reason;
          expect(result.reason).toMatchObject({ status: 429 });
        }
      }
      expect(
        await prisma.authAttempt.count({
          where: {
            kind: 'PASSWORD_RESET_REQUEST',
            identifierHash: tokens.hashRateLimitValue(
              `PASSWORD_RESET_REQUEST:${email}`,
            ),
          },
        }),
      ).toBe(5);
    },
  );
  it('consumes a token once across concurrent confirmations and accepts only the resulting new password', async () => {
    const { admin, password } = await createAdmin(
      'concurrent-reset@example.com',
    );
    const isolatedContext = { ...context, ipAddress: '127.0.0.83' };
    await adminAuth.forgotPassword(admin.email, isolatedContext);
    const token = delivery.takeResetToken(admin.email)!;
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        adminAuth.resetPassword(
          token,
          'Concurrent-reset-password-42!',
          isolatedContext,
        ),
      ),
    );
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    for (const result of results)
      if (result.status === 'rejected')
        expect(result.reason).toMatchObject({ status: 401 });
    await expect(
      adminAuth.login(admin.email, password, isolatedContext),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      adminAuth.login(
        admin.email,
        'Concurrent-reset-password-42!',
        isolatedContext,
      ),
    ).resolves.toHaveProperty('accessToken');
    const hashing = vi.spyOn(passwords, 'hash');
    try {
      await expect(
        adminAuth.resetPassword(
          token,
          'Another-reset-password-42!',
          isolatedContext,
        ),
      ).rejects.toMatchObject({ status: 401 });
      expect(hashing).not.toHaveBeenCalled();
    } finally {
      hashing.mockRestore();
    }
  });
  it('rolls back token consumption, password update and session revocation if audit persistence fails', async () => {
    const { admin, password } = await createAdmin('rollback-reset@example.com');
    const isolatedContext = { ...context, ipAddress: '127.0.0.84' };
    await adminAuth.login(admin.email, password, isolatedContext);
    await adminAuth.forgotPassword(admin.email, isolatedContext);
    const token = delivery.takeResetToken(admin.email)!;
    const original = await prisma.adminUser.findUniqueOrThrow({
      where: { id: admin.id },
    });
    const audit = new AuditService(prisma as PrismaService);
    vi.spyOn(audit, 'recordWith').mockRejectedValue(
      new Error('Injected audit failure'),
    );
    const failing = new AdminAuthService(
      prisma as PrismaService,
      passwords,
      sessions,
      tokens,
      audit,
      config,
      delivery,
    );
    await expect(
      failing.resetPassword(
        token,
        'Rollback-new-password-42!',
        isolatedContext,
      ),
    ).rejects.toThrow('Injected audit failure');
    expect(
      (await prisma.adminUser.findUniqueOrThrow({ where: { id: admin.id } }))
        .passwordHash,
    ).toBe(original.passwordHash);
    expect(
      (
        await prisma.passwordResetToken.findUniqueOrThrow({
          where: { tokenHash: tokens.hashOpaqueToken(token) },
        })
      ).consumedAt,
    ).toBeNull();
    expect(
      await prisma.authSession.count({
        where: { adminUserId: admin.id, revokedAt: null },
      }),
    ).toBe(1);
    await expect(
      adminAuth.resetPassword(
        token,
        'Rollback-new-password-42!',
        isolatedContext,
      ),
    ).resolves.toEqual({ reset: true });
  });
});

describe('customer OTP authentication', () => {
  it('registers explicitly and then authenticates an existing account', async () => {
    const phone = '+919900000001';
    const registrationGrant = await issueRegistrationGrant(phone);
    const registered = await customerAuth.register(
      {
        phoneNumber: phone,
        registrationGrant,
        firstName: 'Asha',
        lastName: 'Rao',
      },
      context,
    );
    expect(registered.authenticated).toBe(true);
    await customerAuth.requestOtp(phone, 'LOGIN', context);
    const loginOtp = delivery.takeOtp(phone)!;
    const login = await customerAuth.verifyLoginOtp(phone, loginOtp, context);
    expect(login.authenticated).toBe(true);
  });

  it('does not attach a verified phone to an arbitrary existing customer', async () => {
    const phone = '+919900000002';
    await prisma.customer.createMany({
      data: [
        { firstName: 'Shared', lastName: 'One', phone },
        { firstName: 'Shared', lastName: 'Two', phone },
      ],
    });
    const registrationGrant = await issueRegistrationGrant(phone);
    await customerAuth.register(
      {
        phoneNumber: phone,
        registrationGrant,
        firstName: 'Explicit',
        lastName: 'Owner',
      },
      context,
    );
    const account = await prisma.customerAccount.findUniqueOrThrow({
      where: { phoneNumber: phone },
      include: { customer: true },
    });
    expect(account.customer.firstName).toBe('Explicit');
    expect(await prisma.customer.count({ where: { phone } })).toBe(3);
  });

  it('enforces resend cooldown and an OTP attempt limit', async () => {
    const phone = '+919900000003';
    await customerAuth.requestOtp(phone, 'LOGIN', context);
    const correct = delivery.takeOtp(phone)!;
    const incorrect = correct === '000000' ? '111111' : '000000';
    await expect(
      customerAuth.requestOtp(phone, 'LOGIN', context),
    ).rejects.toThrow('OTP resend cooldown is active');
    for (let index = 0; index < 5; index += 1) {
      await expect(
        customerAuth.verifyLoginOtp(phone, incorrect, context),
      ).rejects.toThrow('OTP is invalid or expired');
    }
    await expect(
      customerAuth.verifyLoginOtp(phone, correct, context),
    ).rejects.toThrow('OTP is invalid or expired');
  });

  it('rejects expired and already-consumed OTP challenges', async () => {
    const expiredPhone = '+919900000006';
    await customerAuth.requestOtp(expiredPhone, 'LOGIN', context);
    const expiredCode = delivery.takeOtp(expiredPhone)!;
    const createdAt = new Date(Date.now() - 10 * 60_000);
    await prisma.otpChallenge.updateMany({
      where: { phoneNumber: expiredPhone, purpose: 'LOGIN' },
      data: { createdAt, expiresAt: new Date(createdAt.getTime() + 60_000) },
    });
    await expect(
      customerAuth.verifyLoginOtp(expiredPhone, expiredCode, context),
    ).rejects.toThrow('OTP is invalid or expired');

    const consumedPhone = '+919900000007';
    await customerAuth.requestOtp(consumedPhone, 'LOGIN', context);
    const consumedCode = delivery.takeOtp(consumedPhone)!;
    await customerAuth.verifyLoginOtp(consumedPhone, consumedCode, context);
    await expect(
      customerAuth.verifyLoginOtp(consumedPhone, consumedCode, context),
    ).rejects.toThrow('OTP is invalid or expired');
  });

  it('enforces per-phone and per-IP hourly OTP send limits', async () => {
    const phone = '+919900000008';
    const now = new Date();
    await prisma.otpChallenge.createMany({
      data: Array.from({ length: 5 }, (_, index) => ({
        phoneNumber: phone,
        otpHash: 'rate-limit-fixture',
        purpose: index % 2 === 0 ? ('LOGIN' as const) : ('REGISTER' as const),
        expiresAt: new Date(now.getTime() + 300_000),
        requestIpHash: tokens.hashRateLimitValue(`fixture-ip-${index}`),
      })),
    });
    await expect(
      customerAuth.requestOtp(phone, 'LOGIN', context),
    ).rejects.toThrow('OTP request limit exceeded');

    const limitedContext = { ...context, ipAddress: '127.0.0.88' };
    const ipHash = tokens.hashRateLimitValue(limitedContext.ipAddress);
    await prisma.otpChallenge.createMany({
      data: Array.from({ length: 20 }, (_, index) => ({
        phoneNumber: `+91880000${index.toString().padStart(4, '0')}`,
        otpHash: 'rate-limit-fixture',
        purpose: 'LOGIN' as const,
        expiresAt: new Date(now.getTime() + 300_000),
        requestIpHash: ipHash,
      })),
    });
    await expect(
      customerAuth.requestOtp('+919900000009', 'LOGIN', limitedContext),
    ).rejects.toThrow('OTP request limit exceeded');
  });

  it('does not authenticate a blocked customer account', async () => {
    const phone = '+919900000010';
    const registrationGrant = await issueRegistrationGrant(phone);
    await customerAuth.register(
      {
        phoneNumber: phone,
        registrationGrant,
        firstName: 'Blocked',
        lastName: 'Customer',
      },
      context,
    );
    await prisma.customerAccount.update({
      where: { phoneNumber: phone },
      data: { status: 'BLOCKED' },
    });
    await customerAuth.requestOtp(phone, 'LOGIN', context);
    await expect(
      customerAuth.verifyLoginOtp(phone, delivery.takeOtp(phone)!, context),
    ).rejects.toThrow('Invalid authentication credentials');
  });

  it('consumes an OTP exactly once under concurrent verification', async () => {
    const phone = '+919900000004';
    await customerAuth.requestOtp(phone, 'LOGIN', context);
    const code = delivery.takeOtp(phone)!;
    const outcomes = await Promise.allSettled([
      customerAuth.verifyLoginOtp(phone, code, context),
      customerAuth.verifyLoginOtp(phone, code, context),
    ]);
    expect(
      outcomes.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      outcomes.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
  });

  it('rejects an OTP that expires during Argon2 verification', async () => {
    const phone = '+919900000011';
    await customerAuth.requestOtp(phone, 'LOGIN', context);
    const code = delivery.takeOtp(phone)!;
    const verify = passwords.verify.bind(passwords);
    const spy = vi
      .spyOn(passwords, 'verify')
      .mockImplementationOnce(async (hash, candidate) => {
        const valid = await verify(hash, candidate);
        const createdAt = new Date(Date.now() - 120_000);
        await prisma.otpChallenge.updateMany({
          where: { phoneNumber: phone, purpose: 'LOGIN' },
          data: {
            createdAt,
            expiresAt: new Date(createdAt.getTime() + 60_000),
          },
        });
        return valid;
      });
    await expect(
      customerAuth.verifyLoginOtp(phone, code, context),
    ).rejects.toThrow('OTP is invalid or expired');
    spy.mockRestore();
    expect(
      await prisma.otpChallenge.count({
        where: { phoneNumber: phone, consumedAt: { not: null } },
      }),
    ).toBe(0);
  });

  it('rejects an OTP consumed while Argon2 verification is running', async () => {
    const phone = '+919900000012';
    await customerAuth.requestOtp(phone, 'LOGIN', context);
    const code = delivery.takeOtp(phone)!;
    const verify = passwords.verify.bind(passwords);
    const spy = vi
      .spyOn(passwords, 'verify')
      .mockImplementationOnce(async (hash, candidate) => {
        const valid = await verify(hash, candidate);
        await prisma.otpChallenge.updateMany({
          where: { phoneNumber: phone, purpose: 'LOGIN' },
          data: { consumedAt: new Date() },
        });
        return valid;
      });
    await expect(
      customerAuth.verifyLoginOtp(phone, code, context),
    ).rejects.toThrow('OTP is invalid or expired');
    spy.mockRestore();
  });

  it('prevents duplicate customer account creation', async () => {
    const phone = '+919900000005';
    const customerOne = await prisma.customer.create({
      data: { firstName: 'One', lastName: 'Owner', phone },
    });
    const customerTwo = await prisma.customer.create({
      data: { firstName: 'Two', lastName: 'Owner', phone },
    });
    const outcomes = await Promise.allSettled([
      prisma.customerAccount.create({
        data: { customerId: customerOne.id, phoneNumber: phone },
      }),
      prisma.customerAccount.create({
        data: { customerId: customerTwo.id, phoneNumber: phone },
      }),
    ]);
    expect(
      outcomes.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      outcomes.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
  });
});

describe('single-use registration grants', () => {
  it('binds a grant to its phone and leaves it usable after a rolled-back attempt', async () => {
    const phone = '+919900000020';
    const grant = await issueRegistrationGrant(phone);
    await expect(
      customerAuth.register(
        {
          phoneNumber: '+919900000021',
          registrationGrant: grant,
          firstName: 'Wrong',
          lastName: 'Phone',
        },
        context,
      ),
    ).rejects.toThrow('Registration grant is invalid or expired');
    await expect(
      customerAuth.register(
        {
          phoneNumber: phone,
          registrationGrant: grant,
          firstName: 'Correct',
          lastName: 'Phone',
        },
        context,
      ),
    ).resolves.toMatchObject({ authenticated: true });
  });

  it('rejects expired and reused grants', async () => {
    const expiredPhone = '+919900000022';
    const expired = await issueRegistrationGrant(expiredPhone);
    const createdAt = new Date(Date.now() - 120_000);
    await prisma.registrationGrant.updateMany({
      where: { phoneNumber: expiredPhone },
      data: { createdAt, expiresAt: new Date(createdAt.getTime() + 60_000) },
    });
    await expect(
      customerAuth.register(
        {
          phoneNumber: expiredPhone,
          registrationGrant: expired,
          firstName: 'Expired',
          lastName: 'Grant',
        },
        context,
      ),
    ).rejects.toThrow('Registration grant is invalid or expired');

    const phone = '+919900000023';
    const grant = await issueRegistrationGrant(phone);
    const input = {
      phoneNumber: phone,
      registrationGrant: grant,
      firstName: 'Single',
      lastName: 'Use',
    };
    await customerAuth.register(input, context);
    await expect(customerAuth.register(input, context)).rejects.toThrow(
      'Registration grant is invalid or expired',
    );
  });

  it('allows only one concurrent registration with the same grant', async () => {
    const phone = '+919900000024';
    const grant = await issueRegistrationGrant(phone);
    const outcomes = await Promise.allSettled([
      customerAuth.register(
        {
          phoneNumber: phone,
          registrationGrant: grant,
          firstName: 'Concurrent',
          lastName: 'One',
        },
        context,
      ),
      customerAuth.register(
        {
          phoneNumber: phone,
          registrationGrant: grant,
          firstName: 'Concurrent',
          lastName: 'Two',
        },
        context,
      ),
    ]);
    expect(
      outcomes.filter(({ status }) => status === 'fulfilled'),
    ).toHaveLength(1);
    expect(outcomes.filter(({ status }) => status === 'rejected')).toHaveLength(
      1,
    );
  });

  it('rolls back grant consumption on a database failure and permits retry', async () => {
    const phone = '+919900000025';
    const grant = await issueRegistrationGrant(phone);
    await databaseClient.query(`
      CREATE FUNCTION "test_fail_registration"()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW."firstName" = 'FAIL_DB' THEN
          RAISE EXCEPTION 'injected registration failure';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER "test_fail_registration_trg"
      BEFORE INSERT ON "Customer" FOR EACH ROW
      EXECUTE FUNCTION "test_fail_registration"();
    `);
    await expect(
      customerAuth.register(
        {
          phoneNumber: phone,
          registrationGrant: grant,
          firstName: 'FAIL_DB',
          lastName: 'Retry',
        },
        context,
      ),
    ).rejects.toThrow('injected registration failure');
    await expect(
      customerAuth.register(
        {
          phoneNumber: phone,
          registrationGrant: grant,
          firstName: 'Database',
          lastName: 'Retry',
        },
        context,
      ),
    ).resolves.toMatchObject({ authenticated: true });
    await databaseClient.query(
      `DROP TRIGGER "test_fail_registration_trg" ON "Customer"; DROP FUNCTION "test_fail_registration"()`,
    );
  });
});

describe('RBAC administration', () => {
  it('maps initial roles to their intended granular permissions', async () => {
    const roles = await adminUsers.roles();
    for (const [code, expected] of Object.entries(ROLE_PERMISSION_MAP)) {
      const role = roles.find((candidate) => candidate.code === code)!;
      expect(
        role.permissions.map((entry) => entry.permission.code).sort(),
      ).toEqual([...expected].sort());
    }
  });

  it('records role assignment audit events', async () => {
    const actor = await createAdmin('audit-actor@example.com');
    const target = await createAdmin('audit-target@example.com');
    await assignRole(actor.admin.id, 'SUPER_ADMIN');
    const actorLogin = await adminAuth.login(
      actor.admin.email,
      actor.password,
      context,
    );
    const actorSession = await prisma.authSession.findUniqueOrThrow({
      where: { sessionIdentifier: actorLogin.sessionId },
    });
    await adminUsers.replaceRoles(
      target.admin.id,
      ['SUPER_ADMIN'],
      {
        subjectId: actor.admin.id,
        subjectType: 'ADMIN',
        sessionId: actorSession.id,
        permissions: new Set(Object.values(PERMISSIONS)),
      },
      context,
    );
    await expect(
      prisma.authAuditEvent.count({
        where: {
          eventType: 'ROLE_ASSIGNED',
          actorAdminUserId: actor.admin.id,
          targetId: target.admin.id,
        },
      }),
    ).resolves.toBe(1);
  });

  it('rejects unsupported privileged roles and self role changes', async () => {
    const { admin } = await createAdmin('rbac-actor@example.com');
    await createPermissionRole('TEST_LIMITED_ROLE_ASSIGN', admin.id, [
      PERMISSIONS.ADMIN_ROLES_ASSIGN,
      PERMISSIONS.CATALOGUE_READ,
    ]);
    await prisma.adminUserRole.deleteMany({
      where: { adminUserId: admin.id, role: { code: 'ADMIN' } },
    });
    const limitedActor = {
      subjectId: admin.id,
      subjectType: 'ADMIN' as const,
      sessionId: randomUUID(),
      permissions: new Set<string>([PERMISSIONS.CATALOGUE_READ]),
    };
    await expect(
      adminUsers.replaceRoles(admin.id, ['ADMIN'], limitedActor, context),
    ).rejects.toThrow('cannot modify their own role assignments');
    const target = await createAdmin('rbac-target@example.com');
    await expect(
      adminUsers.replaceRoles(
        target.admin.id,
        ['ADMIN'],
        limitedActor,
        context,
      ),
    ).rejects.toThrow('no longer has the required permission');
    // An approved role with a narrowed grant must still be unable to grant
    // the broader SUPER_ADMIN permission set.
    const approved = await createAdmin('rbac-approved-limited@example.com');
    const approvedRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const assignPermission = await prisma.permission.findUniqueOrThrow({
      where: { code: PERMISSIONS.ADMIN_ROLES_ASSIGN },
    });
    await prisma.rolePermission.create({
      data: { roleId: approvedRole.id, permissionId: assignPermission.id },
    });
    try {
      await expect(
        adminUsers.replaceRoles(
          target.admin.id,
          ['SUPER_ADMIN'],
          { ...limitedActor, subjectId: approved.admin.id },
          context,
        ),
      ).rejects.toThrow('cannot grant permissions they do not possess');
    } finally {
      await prisma.rolePermission.delete({
        where: {
          roleId_permissionId: {
            roleId: approvedRole.id,
            permissionId: assignPermission.id,
          },
        },
      });
    }
  });

  it('protects the last active SUPER_ADMIN', async () => {
    const first = await createAdmin('last-super@example.com');
    const actor = await createAdmin('block-actor@example.com');
    const superRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'SUPER_ADMIN' },
      include: { permissions: { include: { permission: true } } },
    });
    await prisma.adminUserRole.create({
      data: { adminUserId: first.admin.id, roleId: superRole.id },
    });
    await prisma.adminUserRole.deleteMany({
      where: {
        roleId: superRole.id,
        adminUserId: { not: first.admin.id },
      },
    });
    const adminRole = await prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const blockPermission = await prisma.permission.findUniqueOrThrow({
      where: { code: PERMISSIONS.ADMIN_USERS_BLOCK },
    });
    await prisma.rolePermission.create({
      data: { roleId: adminRole.id, permissionId: blockPermission.id },
    });
    await expect(
      adminUsers.setStatus(
        first.admin.id,
        'INACTIVE',
        {
          subjectId: actor.admin.id,
          subjectType: 'ADMIN',
          sessionId: randomUUID(),
          permissions: new Set(
            superRole.permissions.map((entry) => entry.permission.code),
          ),
        },
        context,
      ),
    ).rejects.toThrow('last active SUPER_ADMIN');
    await prisma.rolePermission.delete({
      where: {
        roleId_permissionId: {
          roleId: adminRole.id,
          permissionId: blockPermission.id,
        },
      },
    });
  });

  it.each(['blocked', 'demoted'] as const)(
    'rechecks authorization after an administrator is %s concurrently',
    async (revocation) => {
      const actorA = await createAdmin(`stale-a-${revocation}@example.com`);
      const actorB = await createAdmin(`stale-b-${revocation}@example.com`);
      const target = await createAdmin(
        `stale-target-${revocation}@example.com`,
      );
      await Promise.all([
        assignRole(actorA.admin.id, 'SUPER_ADMIN'),
        assignRole(actorB.admin.id, 'SUPER_ADMIN'),
      ]);
      const [loginA, loginB] = await Promise.all([
        adminAuth.login(actorA.admin.email, actorA.password, context),
        adminAuth.login(actorB.admin.email, actorB.password, context),
      ]);
      const [sessionA, sessionB] = await Promise.all([
        prisma.authSession.findUniqueOrThrow({
          where: { sessionIdentifier: loginA.sessionId },
        }),
        prisma.authSession.findUniqueOrThrow({
          where: { sessionIdentifier: loginB.sessionId },
        }),
      ]);
      const principalA = {
        subjectId: actorA.admin.id,
        subjectType: 'ADMIN' as const,
        sessionId: sessionA.id,
        permissions: new Set(Object.values(PERMISSIONS)),
      };
      const principalB = {
        subjectId: actorB.admin.id,
        subjectType: 'ADMIN' as const,
        sessionId: sessionB.id,
        permissions: new Set(Object.values(PERMISSIONS)),
      };

      await databaseClient.query('BEGIN');
      await databaseClient.query(
        `SELECT "id" FROM "AdminUser" WHERE "id" = $1 FOR UPDATE`,
        [actorA.admin.id],
      );
      const revoke =
        revocation === 'blocked'
          ? adminUsers.setStatus(
              actorA.admin.id,
              'BLOCKED',
              principalB,
              context,
            )
          : adminUsers.replaceRoles(
              actorA.admin.id,
              ['ADMIN'],
              principalB,
              context,
            );
      await databaseClient.query('SELECT pg_sleep(0.05)');
      const staleMutation = expect(
        adminUsers.replaceRoles(
          target.admin.id,
          ['ADMIN'],
          principalA,
          context,
        ),
      ).rejects.toThrow(/no longer/iu);
      await databaseClient.query('COMMIT');
      await expect(revoke).resolves.toBeDefined();
      await staleMutation;
      expect(
        await prisma.adminUserRole.count({
          where: {
            adminUserId: target.admin.id,
            role: { code: 'ADMIN' },
          },
        }),
      ).toBe(1);
    },
  );

  it('serializes concurrent role changes and preserves an active SUPER_ADMIN', async () => {
    const first = await createAdmin('concurrent-super-one@example.com');
    const second = await createAdmin('concurrent-super-two@example.com');
    await Promise.all([
      assignRole(first.admin.id, 'SUPER_ADMIN'),
      assignRole(second.admin.id, 'SUPER_ADMIN'),
    ]);
    const principals = await Promise.all(
      [first, second].map(async ({ admin, password }) => {
        const login = await adminAuth.login(admin.email, password, context);
        const session = await prisma.authSession.findUniqueOrThrow({
          where: { sessionIdentifier: login.sessionId },
        });
        return {
          subjectId: admin.id,
          subjectType: 'ADMIN' as const,
          sessionId: session.id,
          permissions: new Set(Object.values(PERMISSIONS)),
        };
      }),
    );
    const outcomes = await Promise.allSettled([
      adminUsers.replaceRoles(
        second.admin.id,
        ['ADMIN'],
        principals[0]!,
        context,
      ),
      adminUsers.replaceRoles(
        first.admin.id,
        ['ADMIN'],
        principals[1]!,
        context,
      ),
    ]);
    expect(
      outcomes.filter(({ status }) => status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      await prisma.adminUser.count({
        where: {
          status: 'ACTIVE',
          roles: { some: { role: { code: 'SUPER_ADMIN' } } },
        },
      }),
    ).toBeGreaterThanOrEqual(1);
  });
});

describe('authentication domain guards', () => {
  it('rejects customer tokens in the admin domain and admin tokens in the customer domain', async () => {
    const { admin, password } = await createAdmin('domain-admin@example.com');
    const adminLogin = await adminAuth.login(admin.email, password, context);
    const adminRequest = {
      headers: { authorization: `Bearer ${adminLogin.accessToken}` },
    } as any;
    await expect(
      access.authenticate(adminRequest, 'ADMIN'),
    ).resolves.toMatchObject({
      subjectId: admin.id,
      subjectType: 'ADMIN',
    });
    await expect(access.authenticate(adminRequest, 'CUSTOMER')).rejects.toThrow(
      'not valid for this authentication domain',
    );

    const phone = '+919900000099';
    const registrationGrant = await issueRegistrationGrant(phone);
    const registered = await customerAuth.register(
      {
        phoneNumber: phone,
        registrationGrant,
        firstName: 'Guard',
        lastName: 'Test',
      },
      context,
    );
    const customerRequest = {
      headers: { authorization: `Bearer ${registered.accessToken}` },
    } as any;
    await expect(
      access.authenticate(customerRequest, 'CUSTOMER'),
    ).resolves.toMatchObject({ subjectType: 'CUSTOMER' });
    await expect(access.authenticate(customerRequest, 'ADMIN')).rejects.toThrow(
      'not valid for this authentication domain',
    );
  });

  it('rejects an access token immediately after its session is revoked', async () => {
    const { admin, password } = await createAdmin('revoked-guard@example.com');
    const login = await adminAuth.login(admin.email, password, context);
    const session = await prisma.authSession.findUniqueOrThrow({
      where: { sessionIdentifier: login.sessionId },
    });
    await sessions.revokeCurrent(
      session.id,
      { subjectId: admin.id, subjectType: 'ADMIN' },
      context,
    );
    await expect(
      access.authenticate(
        { headers: { authorization: `Bearer ${login.accessToken}` } } as any,
        'ADMIN',
      ),
    ).rejects.toThrow('Session is invalid or expired');
  });
});
