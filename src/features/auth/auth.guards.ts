import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  PUBLIC_ROUTE_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from './auth.decorators.js';
import type {
  AuthenticatedPrincipal,
  AuthenticatedRequest,
  AuthSubjectType,
} from './auth.types.js';
import { TokenService } from './token.service.js';
import { isSupportedStaffRole } from './rbac.constants.js';
import { readAdminSession } from './admin-auth.read.js';

@Injectable()
export class AccessGuardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
  ) {}

  async authenticate(
    request: AuthenticatedRequest,
    expectedType: AuthSubjectType,
  ): Promise<AuthenticatedPrincipal> {
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Authentication is required');
    }
    const claims = this.tokens.verifyAccessToken(authorization.slice(7));
    if (claims.subjectType !== expectedType) {
      throw new ForbiddenException(
        'Token is not valid for this authentication domain',
      );
    }
    if (expectedType === 'ADMIN') {
      const session = await readAdminSession(this.prisma, claims.sid);
      if (
        !session ||
        session.subjectType !== expectedType ||
        session.revokedAt ||
        session.expiresAt <= new Date() ||
        !session.adminId ||
        session.adminId !== claims.sub ||
        session.adminStatus !== 'ACTIVE' ||
        session.email === null ||
        session.name === null ||
        session.createdAt === null
      ) {
        throw new UnauthorizedException('Session is invalid or expired');
      }
      const roles = session.roles.filter((role) =>
        isSupportedStaffRole(role.code),
      );
      if (!roles.length)
        throw new ForbiddenException('An approved staff role is required');
      const permissions = new Set(roles.flatMap((role) => role.permissions));
      request.adminProfile = {
        id: session.adminId,
        email: session.email,
        name: session.name,
        status: session.adminStatus,
        lastLoginAt: session.lastLoginAt?.toISOString() ?? null,
        createdAt: session.createdAt.toISOString(),
        roles: roles.map(({ code, name }) => ({ code, name })),
        permissions: [...permissions].sort(),
      };
      return {
        subjectId: session.adminId,
        subjectType: 'ADMIN',
        sessionId: session.id,
        permissions,
        roleCodes: roles.map((role) => role.code),
        rolePermissions: new Map(
          roles.map((role) => [role.code, new Set(role.permissions)]),
        ),
      };
    }
    const session = await this.prisma.authSession.findUnique({
      where: { id: claims.sid },
      include: {
        adminUser: {
          select: {
            id: true,
            status: true,
            roles: {
              select: {
                role: {
                  select: {
                    code: true,
                    permissions: {
                      select: { permission: { select: { code: true } } },
                    },
                  },
                },
              },
            },
          },
        },
        customerAccount: {
          select: {
            id: true,
            status: true,
            customerId: true,
            customer: { select: { status: true } },
          },
        },
      },
    });
    if (
      !session ||
      session.subjectType !== expectedType ||
      session.revokedAt ||
      session.expiresAt <= new Date()
    ) {
      throw new UnauthorizedException('Session is invalid or expired');
    }

    const account = session.customerAccount;
    if (
      !account ||
      account.id !== claims.sub ||
      account.status !== 'ACTIVE' ||
      account.customer.status !== 'ACTIVE'
    ) {
      throw new UnauthorizedException('Session is invalid or expired');
    }
    return {
      subjectId: account.id,
      subjectType: 'CUSTOMER',
      sessionId: session.id,
      customerId: account.customerId,
      permissions: new Set(),
    };
  }
}

abstract class SubjectGuard implements CanActivate {
  abstract readonly subjectType: AuthSubjectType;

  constructor(
    private readonly access: AccessGuardService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (
      this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    request.auth = await this.access.authenticate(request, this.subjectType);
    return true;
  }
}

@Injectable()
export class AdminAuthGuard extends SubjectGuard {
  readonly subjectType = 'ADMIN' as const;

  constructor(access: AccessGuardService, reflector: Reflector) {
    super(access, reflector);
  }
}

@Injectable()
export class CustomerAuthGuard extends SubjectGuard {
  readonly subjectType = 'CUSTOMER' as const;

  constructor(access: AccessGuardService, reflector: Reflector) {
    super(access, reflector);
  }
}

@Injectable()
export class OptionalCustomerAuthGuard implements CanActivate {
  constructor(private readonly access: AccessGuardService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.headers.authorization) return true;
    request.auth = await this.access.authenticate(request, 'CUSTOMER');
    return true;
  }
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requirements = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requirements || requirements.length === 0) {
      throw new ForbiddenException('Permission requirement is not configured');
    }
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (
      !request.auth ||
      request.auth.subjectType !== 'ADMIN' ||
      !requirements.every((permission) =>
        request.auth!.permissions.has(permission),
      )
    ) {
      throw new ForbiddenException('Required permission is missing');
    }
    return true;
  }
}
