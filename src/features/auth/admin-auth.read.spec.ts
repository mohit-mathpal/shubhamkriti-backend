import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/environment.validation.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { AccessGuardService } from './auth.guards.js';
import { AdminAuthService } from './admin-auth.service.js';
import type { AdminSessionRead } from './admin-auth.read.js';
import type { AuthenticatedRequest } from './auth.types.js';
import { TokenService } from './token.service.js';

const userId = '11111111-1111-4111-8111-111111111111';
const sessionId = '22222222-2222-4222-8222-222222222222';
const settings: Record<string, unknown> = {
  JWT_ACCESS_SECRET: 'auth-query-unit-secret-at-least-32-characters',
  JWT_ISSUER: 'auth-query-tests',
  JWT_AUDIENCE: 'auth-query-tests',
  ACCESS_TOKEN_TTL_SECONDS: 900,
};
function tokens(overrides: Record<string, unknown> = {}) {
  return new TokenService({
    getOrThrow: (key: string) => ({ ...settings, ...overrides })[key],
  } as ConfigService<EnvironmentVariables, true>);
}
function row(update: Partial<AdminSessionRead> = {}): AdminSessionRead {
  return {
    id: sessionId,
    subjectType: 'ADMIN',
    expiresAt: new Date(Date.now() + 60000),
    revokedAt: null,
    adminId: userId,
    adminStatus: 'ACTIVE',
    email: 'staff@example.test',
    name: 'Staff',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    lastLoginAt: null,
    roles: [
      {
        code: 'ADMIN',
        name: 'Administrator',
        permissions: ['catalogue.read', 'pricing.read'],
      },
    ],
    ...update,
  };
}
function fixture() {
  let current: AdminSessionRead | undefined = row();
  const query = vi.fn(async () => (current ? [current] : []));
  const prisma = { $queryRaw: query, authSession: { findUnique: vi.fn() } };
  const tokenService = tokens();
  const access = new AccessGuardService(
    prisma as unknown as PrismaService,
    tokenService,
  );
  const token = tokenService.createAccessToken({
    subjectId: userId,
    sessionId,
    subjectType: 'ADMIN',
  });
  const request = (bearer = token) =>
    ({
      headers: { authorization: `Bearer ${bearer}` },
    }) as AuthenticatedRequest;
  return {
    access,
    query,
    request,
    set: (value: AdminSessionRead | undefined) => {
      current = value;
    },
  };
}

describe('Admin authentication statement', () => {
  it('uses one bound statement, preserves live grants and excludes session secrets', async () => {
    const f = fixture();
    const req = f.request();
    const principal = await f.access.authenticate(req, 'ADMIN');
    expect(f.query).toHaveBeenCalledTimes(1);
    const statement = f.query.mock.calls[0] as unknown as [
      { sql: string; values: unknown[] },
    ];
    expect(statement[0].values).toEqual([sessionId]);
    expect(statement[0].sql).not.toContain(sessionId);
    expect(statement[0].sql).not.toMatch(
      /passwordHash|refreshTokenHash|tokenFamilyId|CustomerAccount/,
    );
    expect([...principal.permissions]).toEqual([
      'catalogue.read',
      'pricing.read',
    ]);
    expect(principal.rolePermissions?.get('ADMIN')?.has('pricing.read')).toBe(
      true,
    );
    expect(req.adminProfile?.id).toBe(userId);
  });
  it.each([
    { label: 'missing', value: undefined },
    { label: 'expired', value: row({ expiresAt: new Date(0) }) },
    { label: 'revoked', value: row({ revokedAt: new Date() }) },
    { label: 'inactive', value: row({ adminStatus: 'INACTIVE' }) },
    { label: 'blocked', value: row({ adminStatus: 'BLOCKED' }) },
    { label: 'missing account', value: row({ adminId: null }) },
    { label: 'subject mismatch', value: row({ adminId: sessionId }) },
    {
      label: 'persisted domain mismatch',
      value: row({ subjectType: 'CUSTOMER' }),
    },
  ])('rejects a $label session/account', async ({ value }) => {
    const f = fixture();
    f.set(value);
    const req = f.request();
    await expect(f.access.authenticate(req, 'ADMIN')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(req.adminProfile).toBeUndefined();
  });
  it.each([
    { label: 'tampered signature', token: 'invalid.token.signature' },
    {
      label: 'expired access token',
      token: tokens({ ACCESS_TOKEN_TTL_SECONDS: -1 }).createAccessToken({
        subjectId: userId,
        sessionId,
        subjectType: 'ADMIN',
      }),
    },
    {
      label: 'wrong issuer',
      token: tokens({ JWT_ISSUER: 'another-issuer' }).createAccessToken({
        subjectId: userId,
        sessionId,
        subjectType: 'ADMIN',
      }),
    },
    {
      label: 'wrong audience',
      token: tokens({ JWT_AUDIENCE: 'another-audience' }).createAccessToken({
        subjectId: userId,
        sessionId,
        subjectType: 'ADMIN',
      }),
    },
  ])('rejects $label before accessing the database', async ({ token }) => {
    const f = fixture();
    await expect(
      f.access.authenticate(f.request(token), 'ADMIN'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(f.query).not.toHaveBeenCalled();
  });
  it('rejects missing authorization and the wrong token domain before a query', async () => {
    const f = fixture();
    await expect(
      f.access.authenticate({ headers: {} } as AuthenticatedRequest, 'ADMIN'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const customer = tokens().createAccessToken({
      subjectId: userId,
      sessionId,
      subjectType: 'CUSTOMER',
    });
    await expect(
      f.access.authenticate(f.request(customer), 'ADMIN'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.query).not.toHaveBeenCalled();
  });
  it('rechecks role assignments and permissions on every authentication', async () => {
    const f = fixture();
    expect(
      (await f.access.authenticate(f.request(), 'ADMIN')).permissions.has(
        'catalogue.read',
      ),
    ).toBe(true);
    f.set(
      row({
        roles: [
          {
            code: 'SUPER_ADMIN',
            name: 'Super administrator',
            permissions: ['orders.read'],
          },
        ],
      }),
    );
    const next = await f.access.authenticate(f.request(), 'ADMIN');
    expect(next.roleCodes).toEqual(['SUPER_ADMIN']);
    expect(next.permissions.has('catalogue.read')).toBe(false);
    expect(next.permissions.has('orders.read')).toBe(true);
    expect(f.query).toHaveBeenCalledTimes(2);
    f.set(row({ roles: [] }));
    await expect(
      f.access.authenticate(f.request(), 'ADMIN'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
  it('does not borrow grants from unsupported roles', async () => {
    const f = fixture();
    f.set(
      row({
        roles: [
          {
            code: 'ADMIN',
            name: 'Administrator',
            permissions: ['catalogue.read'],
          },
          {
            code: 'HISTORICAL_ROLE',
            name: 'Historical role',
            permissions: ['pricing.update'],
          },
        ],
      }),
    );
    const req = f.request();
    const p = await f.access.authenticate(req, 'ADMIN');
    expect([...p.permissions]).toEqual(['catalogue.read']);
    expect(p.rolePermissions?.has('HISTORICAL_ROLE')).toBe(false);
    expect(req.adminProfile?.roles).toEqual([
      { code: 'ADMIN', name: 'Administrator' },
    ]);
  });
  it('keeps concurrent snapshots and permission sets independent', async () => {
    const f = fixture();
    const requests = Array.from({ length: 12 }, () => f.request());
    const principals = await Promise.all(
      requests.map((req) => f.access.authenticate(req, 'ADMIN')),
    );
    expect(f.query).toHaveBeenCalledTimes(12);
    expect(new Set(principals.map((p) => p.permissions)).size).toBe(12);
    expect(new Set(requests.map((req) => req.adminProfile)).size).toBe(12);
  });
  it('returns the existing /me wire shape without another database query', async () => {
    const f = fixture();
    const req = f.request();
    const p = await f.access.authenticate(req, 'ADMIN');
    const args = Array.from(
      { length: 7 },
      () => undefined,
    ) as unknown as ConstructorParameters<typeof AdminAuthService>;
    const auth = new AdminAuthService(...args);
    const profile = await auth.me(p, req.adminProfile);
    expect(profile).toEqual({
      id: userId,
      email: 'staff@example.test',
      name: 'Staff',
      status: 'ACTIVE',
      lastLoginAt: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      roles: [{ code: 'ADMIN', name: 'Administrator' }],
      permissions: ['catalogue.read', 'pricing.read'],
    });
    expect(f.query).toHaveBeenCalledTimes(1);
    await expect(auth.me(p, undefined)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(
      auth.me(p, { ...profile, id: sessionId }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
