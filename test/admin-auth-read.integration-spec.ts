import request from 'supertest';
import {
  catalogueAuthorizationFixture,
  authorizationConfig,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../src/config/environment.validation.js';
import { TokenService } from '../src/features/auth/token.service.js';
import { readAdminSession } from '../src/features/auth/admin-auth.read.js';

describe('Admin authentication read consolidation over PostgreSQL', () => {
  let f: CatalogueAuthorizationFixture;
  beforeAll(async () => {
    f = await catalogueAuthorizationFixture();
    await f.app.init();
  }, 120000);
  afterAll(async () => {
    await f?.close();
  });
  const me = (token?: string) => {
    const call = request(f.app.getHttpServer()).get('/api/v1/admin/auth/me');
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };

  it('returns the compatible profile in one SQL read without a second Admin lookup', async () => {
    const { user, token } = f.users['ADMIN']!;
    await f.prisma.adminUser.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });
    // Build the previous wire response independently, before counting reads.
    const original = await f.prisma.adminUser.findUniqueOrThrow({
      where: { id: user.id },
      include: {
        roles: {
          include: {
            role: {
              include: { permissions: { include: { permission: true } } },
            },
          },
        },
      },
    });
    const expected = {
      id: original.id,
      email: original.email,
      name: original.name,
      status: original.status,
      lastLoginAt: original.lastLoginAt?.toISOString() ?? null,
      createdAt: original.createdAt.toISOString(),
      roles: original.roles.map(({ role }) => ({
        code: role.code,
        name: role.name,
      })),
      permissions: [
        ...new Set(
          original.roles.flatMap(({ role }) =>
            role.permissions.map(({ permission }) => permission.code),
          ),
        ),
      ].sort(),
    };
    const sql = vi.spyOn(f.prisma, '$queryRaw');
    const repeatedLookup = vi.spyOn(f.prisma.adminUser, 'findUniqueOrThrow');
    try {
      const response = await me(token).expect(200);
      expect(response.body).toEqual(expected);
      expect(sql).toHaveBeenCalledTimes(1);
      expect(repeatedLookup).not.toHaveBeenCalled();
      expect(Object.keys(response.body).sort()).toEqual(
        [
          'id',
          'email',
          'name',
          'status',
          'lastLoginAt',
          'createdAt',
          'roles',
          'permissions',
        ].sort(),
      );
    } finally {
      sql.mockRestore();
      repeatedLookup.mockRestore();
    }
  });

  it('keeps normal protected Admin API requests authorized', async () => {
    const sql = vi.spyOn(f.prisma, '$queryRaw');
    try {
      const result = await request(f.app.getHttpServer())
        .get('/api/v1/admin/catalogue/categories')
        .set('Authorization', `Bearer ${f.users['ADMIN']!.token}`)
        .expect(200);
      expect(
        result.body.some((item: { id: string }) => item.id === f.category.id),
      ).toBe(true);
      // One auth statement; the ordinary catalogue read is a separate ORM call.
      expect(sql).toHaveBeenCalledTimes(1);
    } finally {
      sql.mockRestore();
    }
  });

  it.each(['expired', 'revoked'] as const)(
    'rejects %s persisted sessions with valid access tokens',
    async (kind) => {
      const staff = await f.staff(['ADMIN']);
      await f.prisma.authSession.update({
        where: { id: staff.session.id },
        data:
          kind === 'expired'
            ? {
                createdAt: new Date(Date.now() - 120000),
                lastUsedAt: new Date(Date.now() - 120000),
                expiresAt: new Date(Date.now() - 60000),
              }
            : { revokedAt: new Date() },
      });
      await me(staff.token).expect(401);
    },
  );

  it.each(['INACTIVE', 'BLOCKED'] as const)(
    'rejects %s accounts immediately',
    async (status) => {
      const staff = await f.staff(['ADMIN']);
      await me(staff.token).expect(200);
      await f.prisma.adminUser.update({
        where: { id: staff.user.id },
        data: { status },
      });
      await me(staff.token).expect(401);
    },
  );

  it('observes role reassignment and removal on the next request', async () => {
    const staff = await f.staff(['ADMIN']);
    expect(
      (await me(staff.token).expect(200)).body.roles.map(
        (r: { code: string }) => r.code,
      ),
    ).toEqual(['ADMIN']);
    const superRole = await f.prisma.role.findUniqueOrThrow({
      where: { code: 'SUPER_ADMIN' },
    });
    await f.prisma.adminUserRole.deleteMany({
      where: { adminUserId: staff.user.id },
    });
    await f.prisma.adminUserRole.create({
      data: { adminUserId: staff.user.id, roleId: superRole.id },
    });
    expect(
      (await me(staff.token).expect(200)).body.roles.map(
        (r: { code: string }) => r.code,
      ),
    ).toEqual(['SUPER_ADMIN']);
    await f.prisma.adminUserRole.deleteMany({
      where: { adminUserId: staff.user.id },
    });
    await me(staff.token).expect(403);
  });

  it('observes permission removal and restoration without a permission cache', async () => {
    const staff = f.users['ADMIN']!;
    const role = await f.prisma.role.findUniqueOrThrow({
      where: { code: 'ADMIN' },
    });
    const permission = await f.prisma.permission.findUniqueOrThrow({
      where: { code: 'catalogue.read' },
    });
    const route = () =>
      request(f.app.getHttpServer())
        .get('/api/v1/admin/catalogue/categories')
        .set('Authorization', `Bearer ${staff.token}`);
    await route().expect(200);
    await f.prisma.rolePermission.delete({
      where: {
        roleId_permissionId: { roleId: role.id, permissionId: permission.id },
      },
    });
    try {
      await route().expect(403);
      expect(
        (await me(staff.token).expect(200)).body.permissions,
      ).not.toContain('catalogue.read');
    } finally {
      await f.prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
    await route().expect(200);
    expect((await me(staff.token).expect(200)).body.permissions).toContain(
      'catalogue.read',
    );
  });

  it('rejects unauthorized, expired, wrong-domain and unsupported-role requests', async () => {
    const sql = vi.spyOn(f.prisma, '$queryRaw');
    const config = (extra: Record<string, unknown>) =>
      new ConfigService({ ...authorizationConfig, ...extra }) as ConfigService<
        EnvironmentVariables,
        true
      >;
    try {
      await me().expect(401);
      await me('invalid.token.signature').expect(401);
      const subject = {
        subjectId: f.users['ADMIN']!.user.id,
        sessionId: f.users['ADMIN']!.session.id,
        subjectType: 'ADMIN' as const,
      };
      await me(
        new TokenService(
          config({ ACCESS_TOKEN_TTL_SECONDS: -1 }),
        ).createAccessToken(subject),
      ).expect(401);
      await me(
        new TokenService(config({})).createAccessToken({
          ...subject,
          subjectType: 'CUSTOMER',
        }),
      ).expect(403);
      expect(sql).not.toHaveBeenCalled();
      await me(f.users['NONE']!.token).expect(403);
      await me(f.users['CATALOGUE_MANAGER']!.token).expect(403);
    } finally {
      sql.mockRestore();
    }
  });

  it('does not accept another subject ID or a client-supplied profile', async () => {
    const staff = await f.staff(['ADMIN']);
    const tokens = new TokenService(
      new ConfigService(authorizationConfig) as ConfigService<
        EnvironmentVariables,
        true
      >,
    );
    const forgedSubject = tokens.createAccessToken({
      subjectId: f.users['ADMIN']!.user.id,
      sessionId: staff.session.id,
      subjectType: 'ADMIN',
    });
    await me(forgedSubject).expect(401);
    const response = await me(staff.token)
      .query({
        id: f.users['ADMIN']!.user.id,
        adminProfile: { id: f.users['ADMIN']!.user.id },
      })
      .expect(200);
    expect(response.body.id).toBe(staff.user.id);
  });

  it('authenticates concurrent requests independently without mixing profiles', async () => {
    const a = await f.staff(['ADMIN']),
      b = await f.staff(['SUPER_ADMIN']);
    const callers = Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b));
    const sql = vi.spyOn(f.prisma, '$queryRaw');
    try {
      const responses = await Promise.all(
        callers.map((staff) => me(staff.token).expect(200)),
      );
      responses.forEach((response, i) =>
        expect(response.body.id).toBe(callers[i]!.user.id),
      );
      expect(sql).toHaveBeenCalledTimes(12);
    } finally {
      sql.mockRestore();
    }
  });

  it('preserves logout and immediate revocation checks', async () => {
    const staff = await f.staff(['ADMIN']);
    await me(staff.token).expect(200);
    await request(f.app.getHttpServer())
      .post('/api/v1/admin/auth/logout')
      .set('Authorization', `Bearer ${staff.token}`)
      .expect(204);
    await me(staff.token).expect(401);
    expect(
      (
        await f.prisma.authSession.findUniqueOrThrow({
          where: { id: staff.session.id },
        })
      ).revokedAt,
    ).not.toBeNull();
  });

  it('uses the same public schema as the ORM regardless of search_path', async () => {
    const session = f.users['ADMIN']!.session;
    await f.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL search_path TO pg_catalog`;
      const value = await readAdminSession(tx, session.id);
      expect(value?.adminId).toBe(f.users['ADMIN']!.user.id);
      expect(value?.roles.some((role) => role.code === 'ADMIN')).toBe(true);
    });
  });
});
