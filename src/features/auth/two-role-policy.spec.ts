import { ForbiddenException } from '@nestjs/common';
import { AccessGuardService } from './auth.guards.js';
import type { AuthenticatedRequest } from './auth.types.js';
import {
  ROLE_CODES,
  ROLE_DEFINITIONS,
  ROLE_PERMISSION_MAP,
} from './rbac.constants.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { TokenService } from './token.service.js';

describe('Two-role staff policy', () => {
  it('seeds and exposes exactly the two approved role definitions', () => {
    expect(Object.keys(ROLE_CODES).sort()).toEqual(['ADMIN', 'SUPER_ADMIN']);
    expect(Object.keys(ROLE_DEFINITIONS).sort()).toEqual([
      'ADMIN',
      'SUPER_ADMIN',
    ]);
    expect(Object.keys(ROLE_PERMISSION_MAP).sort()).toEqual([
      'ADMIN',
      'SUPER_ADMIN',
    ]);
    expect(ROLE_PERMISSION_MAP.SUPER_ADMIN).toContain('admin.roles.assign');
    expect(ROLE_PERMISSION_MAP.ADMIN).not.toContain('admin.roles.assign');
  });
  function fixture(codes: string[]) {
    const roles = codes.map((code) => ({
      code,
      name: code,
      permissions: [code === 'ADMIN' ? 'catalogue.read' : 'pricing.update'],
    }));
    const prisma = {
      $queryRaw: vi.fn(async () => [
        {
          id: 'session',
          subjectType: 'ADMIN',
          revokedAt: null,
          expiresAt: new Date(Date.now() + 60000),
          adminId: 'staff',
          adminStatus: 'ACTIVE',
          roles,
          email: 'staff@example.test',
          name: 'Staff',
          createdAt: new Date(),
          lastLoginAt: null,
        },
      ]),
    };
    const tokens = {
      verifyAccessToken: vi.fn(() => ({
        sid: 'session',
        sub: 'staff',
        subjectType: 'ADMIN',
        roleCodes: ['SUPER_ADMIN'],
      })),
    };
    return new AccessGuardService(
      prisma as unknown as PrismaService,
      tokens as unknown as TokenService,
    );
  }
  it.each([
    { codes: [] },
    { codes: ['CATALOGUE_MANAGER'] },
    { codes: ['CUSTOMER_SUPPORT', 'ORDER_MANAGER'] },
  ])(
    'rejects unsupported or missing roles $codes despite signed role claims',
    async ({ codes }) => {
      await expect(
        fixture(codes).authenticate(
          {
            headers: { authorization: 'Bearer token' },
          } as AuthenticatedRequest,
          'ADMIN',
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );
  it('uses only approved-role grants for a mixed historical assignment', async () => {
    const principal = await fixture([
      'ADMIN',
      'CATALOGUE_MANAGER',
    ]).authenticate(
      { headers: { authorization: 'Bearer token' } } as AuthenticatedRequest,
      'ADMIN',
    );
    expect(principal.roleCodes).toEqual(['ADMIN']);
    expect([...principal.permissions]).toEqual(['catalogue.read']);
    expect(principal.rolePermissions?.has('CATALOGUE_MANAGER')).toBe(false);
  });
});
