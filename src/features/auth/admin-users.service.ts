import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  type AuthAccountStatus,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from './audit.service.js';
import type { AuthenticatedPrincipal, RequestContext } from './auth.types.js';
import { normalizeEmail, normalizeName } from './normalization.js';
import { PasswordService } from './password.service.js';
import {
  PERMISSIONS,
  ROLE_CODES,
  isSupportedStaffRole,
} from './rbac.constants.js';

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const users = await this.prisma.adminUser.findMany({
      orderBy: { createdAt: 'desc' },
      include: { roles: { include: { role: true } } },
    });
    return users.map((user) => this.response(user));
  }

  async get(id: string) {
    const user = await this.prisma.adminUser.findUnique({
      where: { id },
      include: { roles: { include: { role: true } } },
    });
    if (!user) throw new NotFoundException('Administrator was not found');
    return this.response(user);
  }

  async create(
    input: {
      email: string;
      password: string;
      name: string;
      roleCodes: string[];
    },
    actor: AuthenticatedPrincipal,
    context: RequestContext,
  ) {
    const passwordHash = await this.passwords.hash(input.password);
    try {
      const id = await this.prisma.$transaction(async (tx) => {
        const actorPermissions = await this.authorizePrivilegedMutation(
          tx,
          actor,
          PERMISSIONS.ADMIN_USERS_CREATE,
        );
        const roles = await this.authorizedRoles(
          tx,
          input.roleCodes,
          actorPermissions,
        );
        const admin = await tx.adminUser.create({
          data: {
            email: normalizeEmail(input.email),
            passwordHash,
            name: normalizeName(input.name),
          },
        });
        await tx.adminUserRole.createMany({
          data: roles.map((role) => ({
            adminUserId: admin.id,
            roleId: role.id,
            assignedByAdminId: actor.subjectId,
          })),
        });
        await this.audit.recordWith(tx, {
          eventType: 'ADMIN_USER_CREATED',
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: 'ADMIN_USER',
          targetId: admin.id,
          context,
          metadata: { roleCodes: roles.map((role) => role.code) },
        });
        return admin.id;
      });
      return this.get(id);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Administrator email already exists');
      }
      throw error;
    }
  }

  async update(
    id: string,
    input: { email?: string; name?: string },
    actor: AuthenticatedPrincipal,
    context: RequestContext,
  ) {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.authorizePrivilegedMutation(
          tx,
          actor,
          PERMISSIONS.ADMIN_USERS_UPDATE,
        );
        await this.lockTargetAdmin(tx, id, actor.subjectId);
        const result = await tx.adminUser.updateMany({
          where: { id },
          data: {
            ...(input.email === undefined
              ? {}
              : { email: normalizeEmail(input.email) }),
            ...(input.name === undefined
              ? {}
              : { name: normalizeName(input.name) }),
          },
        });
        if (result.count !== 1) {
          throw new NotFoundException('Administrator was not found');
        }
        await this.audit.recordWith(tx, {
          eventType: 'ADMIN_USER_UPDATED',
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: 'ADMIN_USER',
          targetId: id,
          context,
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Administrator email already exists');
      }
      throw error;
    }
    return this.get(id);
  }

  async setStatus(
    id: string,
    status: AuthAccountStatus,
    actor: AuthenticatedPrincipal,
    context: RequestContext,
  ) {
    if (id === actor.subjectId && status !== 'ACTIVE') {
      throw new ForbiddenException('An administrator cannot deactivate itself');
    }
    await this.prisma.$transaction(async (tx) => {
      await this.authorizePrivilegedMutation(
        tx,
        actor,
        PERMISSIONS.ADMIN_USERS_BLOCK,
      );
      await this.lockTargetAdmin(tx, id, actor.subjectId);
      const target = await tx.adminUser.findUnique({
        where: { id },
        include: { roles: { include: { role: true } } },
      });
      if (!target) throw new NotFoundException('Administrator was not found');
      if (
        target.status === 'ACTIVE' &&
        status !== 'ACTIVE' &&
        target.roles.some(({ role }) => role.code === ROLE_CODES.SUPER_ADMIN)
      ) {
        await this.assertAnotherActiveSuperAdmin(tx, id);
      }
      await tx.adminUser.update({ where: { id }, data: { status } });
      if (status !== 'ACTIVE') {
        await tx.authSession.updateMany({
          where: { adminUserId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await this.audit.recordWith(tx, {
        eventType:
          status === 'BLOCKED' ? 'ACCOUNT_BLOCKED' : 'ADMIN_STATUS_CHANGED',
        actorSubjectType: 'ADMIN',
        actorAdminUserId: actor.subjectId,
        sessionId: actor.sessionId,
        targetType: 'ADMIN_USER',
        targetId: id,
        context,
        metadata: { previousStatus: target.status, status },
      });
    });
    return this.get(id);
  }

  async replaceRoles(
    id: string,
    roleCodes: string[],
    actor: AuthenticatedPrincipal,
    context: RequestContext,
  ) {
    if (id === actor.subjectId) {
      throw new ForbiddenException(
        'Administrators cannot modify their own role assignments',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      const actorPermissions = await this.authorizePrivilegedMutation(
        tx,
        actor,
        PERMISSIONS.ADMIN_ROLES_ASSIGN,
      );
      await this.lockTargetAdmin(tx, id, actor.subjectId);
      const roles = await this.authorizedRoles(tx, roleCodes, actorPermissions);
      const target = await tx.adminUser.findUnique({
        where: { id },
        include: { roles: { include: { role: true } } },
      });
      if (!target) throw new NotFoundException('Administrator was not found');
      const before = target.roles.map(({ role }) => role.code);
      const hadSuper = before.includes(ROLE_CODES.SUPER_ADMIN);
      const willHaveSuper = roles.some(
        (role) => role.code === ROLE_CODES.SUPER_ADMIN,
      );
      if (target.status === 'ACTIVE' && hadSuper && !willHaveSuper) {
        await this.assertAnotherActiveSuperAdmin(tx, id);
      }
      await tx.adminUserRole.deleteMany({ where: { adminUserId: id } });
      await tx.adminUserRole.createMany({
        data: roles.map((role) => ({
          adminUserId: id,
          roleId: role.id,
          assignedByAdminId: actor.subjectId,
        })),
      });
      const after = roles.map((role) => role.code);
      for (const code of after.filter((code) => !before.includes(code))) {
        await this.audit.recordWith(tx, {
          eventType: 'ROLE_ASSIGNED',
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: 'ADMIN_USER',
          targetId: id,
          context,
          metadata: { roleCode: code },
        });
      }
      for (const code of before.filter((code) => !after.includes(code))) {
        await this.audit.recordWith(tx, {
          eventType: 'ROLE_REMOVED',
          actorSubjectType: 'ADMIN',
          actorAdminUserId: actor.subjectId,
          sessionId: actor.sessionId,
          targetType: 'ADMIN_USER',
          targetId: id,
          context,
          metadata: { roleCode: code },
        });
      }
    });
    return this.get(id);
  }

  async roles() {
    return this.prisma.role.findMany({
      where: { code: { in: Object.values(ROLE_CODES) } },
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        description: true,
        isSystem: true,
        permissions: {
          select: { permission: { select: { code: true } } },
        },
      },
    });
  }

  permissions() {
    return this.prisma.permission.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, description: true },
    });
  }

  private async authorizedRoles(
    tx: Prisma.TransactionClient,
    roleCodes: string[],
    actorPermissions: ReadonlySet<string>,
  ) {
    const uniqueCodes = [...new Set(roleCodes)];
    if (uniqueCodes.some((code) => !isSupportedStaffRole(code))) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN and ADMIN may be assigned',
      );
    }
    if (uniqueCodes.length === 0) {
      throw new ConflictException('At least one role is required');
    }
    const roles = await tx.role.findMany({
      where: { code: { in: uniqueCodes }, isSystem: true },
      include: {
        permissions: { include: { permission: { select: { code: true } } } },
      },
    });
    if (roles.length !== uniqueCodes.length) {
      throw new NotFoundException('One or more roles were not found');
    }
    const unowned = roles.flatMap((role) =>
      role.permissions
        .map(({ permission }) => permission.code)
        .filter((permission) => !actorPermissions.has(permission)),
    );
    if (unowned.length > 0) {
      throw new ForbiddenException(
        'An administrator cannot grant permissions they do not possess',
      );
    }
    return roles;
  }

  /**
   * Every privileged mutation takes this transaction-scoped lock before any
   * AdminUser row lock. Bootstrap and last-SUPER_ADMIN protection use the same
   * key, which gives role/status changes one deadlock-free authorization order.
   */
  private async authorizePrivilegedMutation(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedPrincipal,
    requiredPermission: string,
  ): Promise<ReadonlySet<string>> {
    await tx.$queryRaw(Prisma.sql`
      WITH lock_acquired AS (
        SELECT pg_advisory_xact_lock(hashtextextended('last-super-admin', 3))
      ) SELECT true AS "locked" FROM lock_acquired
    `);
    const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "AdminUser"
       WHERE "id" = ${actor.subjectId}::uuid
       FOR UPDATE
    `);
    if (locked.length !== 1) {
      throw new ForbiddenException('Administrator is no longer authorized');
    }
    const current = await tx.adminUser.findUnique({
      where: { id: actor.subjectId },
      include: {
        roles: {
          include: {
            role: {
              include: {
                permissions: { include: { permission: true } },
              },
            },
          },
        },
      },
    });
    if (!current || current.status !== 'ACTIVE') {
      throw new ForbiddenException('Administrator is no longer authorized');
    }
    const permissions = new Set(
      current.roles
        .filter(({ role }) => isSupportedStaffRole(role.code))
        .flatMap(({ role }) =>
          role.permissions.map(({ permission }) => permission.code),
        ),
    );
    if (!permissions.has(requiredPermission)) {
      throw new ForbiddenException(
        'Administrator no longer has the required permission',
      );
    }
    return permissions;
  }

  private async lockTargetAdmin(
    tx: Prisma.TransactionClient,
    targetId: string,
    actorId: string,
  ): Promise<void> {
    if (targetId === actorId) return;
    await tx.$queryRaw(Prisma.sql`
      SELECT "id" FROM "AdminUser"
       WHERE "id" = ${targetId}::uuid
       FOR UPDATE
    `);
  }

  private async assertAnotherActiveSuperAdmin(
    tx: Prisma.TransactionClient,
    excludedId: string,
  ): Promise<void> {
    const count = await tx.adminUser.count({
      where: {
        id: { not: excludedId },
        status: 'ACTIVE',
        roles: { some: { role: { code: ROLE_CODES.SUPER_ADMIN } } },
      },
    });
    if (count === 0) {
      throw new ConflictException(
        'The last active SUPER_ADMIN cannot be removed or deactivated',
      );
    }
  }

  private response(user: {
    id: string;
    email: string;
    name: string;
    status: AuthAccountStatus;
    createdAt: Date;
    updatedAt: Date;
    lastLoginAt: Date | null;
    roles: Array<{ role: { code: string; name: string } }>;
  }) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      status: user.status,
      roles: user.roles.map(({ role }) => ({
        code: role.code,
        name: role.name,
      })),
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    };
  }
}
