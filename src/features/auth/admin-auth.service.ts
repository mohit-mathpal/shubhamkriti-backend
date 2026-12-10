import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from './audit.service.js';
import {
  PASSWORD_RESET_DELIVERY,
  type PasswordResetDelivery,
} from './delivery.service.js';
import { normalizeEmail } from './normalization.js';
import { PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';
import type {
  AdminProfile,
  AuthenticatedPrincipal,
  RequestContext,
} from './auth.types.js';
import { isSupportedStaffRole } from './rbac.constants.js';

@Injectable()
export class AdminAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Inject(PASSWORD_RESET_DELIVERY)
    private readonly resetDelivery: PasswordResetDelivery,
  ) {}

  async login(emailInput: string, password: string, context: RequestContext) {
    const email = normalizeEmail(emailInput);
    const identifierHash = this.tokens.hashRateLimitValue(email);
    const ipHash = this.tokens.hashRateLimitValue(
      context.ipAddress ?? 'unknown',
    );
    const ipLockValue = Buffer.from(ipHash).toString('hex');
    const windowStart = new Date(
      Date.now() -
        this.config.getOrThrow<number>('ADMIN_LOGIN_WINDOW_SECONDS') * 1_000,
    );
    const maximum = this.config.getOrThrow<number>('ADMIN_LOGIN_MAX_ATTEMPTS');

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        WITH "lockKeys"("lockKey") AS (
          VALUES
            (hashtextextended(${email}, 20)),
            (hashtextextended(${ipLockValue}, 21))
        ), "orderedLocks" AS MATERIALIZED (
          SELECT "lockKey" FROM "lockKeys" ORDER BY "lockKey"
        ), "acquiredLocks" AS MATERIALIZED (
          SELECT pg_advisory_xact_lock("lockKey") FROM "orderedLocks"
        )
        SELECT count(*)::integer AS "lockCount" FROM "acquiredLocks"
      `);
      const [identifierFailures, ipFailures, admin] = await Promise.all([
        tx.authAttempt.count({
          where: {
            kind: 'ADMIN_LOGIN',
            identifierHash,
            succeeded: false,
            createdAt: { gte: windowStart },
          },
        }),
        tx.authAttempt.count({
          where: {
            kind: 'ADMIN_LOGIN',
            ipHash,
            succeeded: false,
            createdAt: { gte: windowStart },
          },
        }),
        tx.adminUser.findUnique({
          where: { email },
          include: { roles: { include: { role: true } } },
        }),
      ]);
      if (identifierFailures >= maximum || ipFailures >= maximum * 5) {
        return { kind: 'limited' as const };
      }
      const validPassword = await this.passwords.verifyOrDummy(
        admin?.passwordHash,
        password,
      );
      const succeeded =
        !!admin &&
        admin.status === 'ACTIVE' &&
        validPassword &&
        admin.roles.some(({ role }) => isSupportedStaffRole(role.code));
      await tx.authAttempt.create({
        data: {
          kind: 'ADMIN_LOGIN',
          identifierHash,
          ipHash,
          succeeded,
        },
      });
      if (!succeeded) {
        await this.audit.recordWith(tx, {
          eventType: 'ADMIN_LOGIN_FAILED',
          targetType: 'ADMIN_EMAIL_HASH',
          targetId: Buffer.from(identifierHash).toString('hex'),
          context,
        });
        return { kind: 'invalid' as const };
      }
      await tx.adminUser.update({
        where: { id: admin.id },
        data: { lastLoginAt: new Date() },
      });
      await this.audit.recordWith(tx, {
        eventType: 'ADMIN_LOGIN_SUCCEEDED',
        actorSubjectType: 'ADMIN',
        actorAdminUserId: admin.id,
        context,
      });
      return { kind: 'success' as const, admin };
    });

    if (result.kind === 'limited') {
      throw new HttpException(
        'Authentication attempt limit exceeded',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (result.kind !== 'success') {
      throw new UnauthorizedException('Invalid authentication credentials');
    }
    return this.sessions.create(
      { subjectId: result.admin.id, subjectType: 'ADMIN' },
      context,
    );
  }

  refresh(refreshToken: string, context: RequestContext) {
    return this.sessions.refresh(refreshToken, 'ADMIN', context);
  }

  async forgotPassword(
    emailInput: string,
    context: RequestContext,
  ): Promise<{ accepted: true }> {
    const email = normalizeEmail(emailInput);
    // Configuration failures are identical for known and unknown accounts.
    this.resetDelivery.assertAvailable();
    await this.limitPasswordReset(
      'PASSWORD_RESET_REQUEST',
      email,
      context,
      5,
      3600,
    );
    const admin = await this.prisma.adminUser.findUnique({ where: { email } });
    if (admin?.status === 'ACTIVE') {
      const rawToken = this.tokens.generateOpaqueToken();
      const reset = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          // PostgreSQL's lock function returns void, which the Prisma pg adapter
          // cannot deserialize. Keep the lock inside a materialized CTE and
          // expose only a supported scalar result, as with the rate-limit locks.
          Prisma.sql`
            WITH "locked" AS MATERIALIZED (
              SELECT pg_advisory_xact_lock(hashtextextended(${email}, 32))
            )
            SELECT count(*)::integer AS "lockCount" FROM "locked"
          `,
        );
        await tx.passwordResetToken.updateMany({
          where: {
            adminUserId: admin.id,
            consumedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { consumedAt: new Date() },
        });
        return tx.passwordResetToken.create({
          data: {
            adminUserId: admin.id,
            tokenHash: this.tokens.hashOpaqueToken(rawToken),
            expiresAt: new Date(
              Date.now() +
                this.config.getOrThrow<number>('PASSWORD_RESET_TTL_SECONDS') *
                  1_000,
            ),
          },
        });
      });
      try {
        await this.resetDelivery.deliver(email, rawToken);
      } catch {
        await this.prisma.passwordResetToken.update({
          where: { id: reset.id },
          data: { consumedAt: new Date() },
        });
        // A provider failure must not reveal that this account exists. Accepted
        // means the request was received, never that an email was delivered.
        await this.audit.record({
          eventType: 'PASSWORD_RESET_DELIVERY_FAILED',
          targetType: 'ADMIN_EMAIL_HASH',
          targetId: Buffer.from(this.tokens.hashRateLimitValue(email)).toString(
            'hex',
          ),
          context,
        });
      }
    }
    await this.audit.record({
      eventType: 'PASSWORD_RESET_REQUESTED',
      targetType: 'ADMIN_EMAIL_HASH',
      targetId: Buffer.from(this.tokens.hashRateLimitValue(email)).toString(
        'hex',
      ),
      context,
    });
    return { accepted: true };
  }

  async resetPassword(
    rawToken: string,
    newPassword: string,
    context: RequestContext,
  ): Promise<{ reset: true }> {
    const tokenHash = this.tokens.hashOpaqueToken(rawToken);
    await this.limitPasswordReset(
      'PASSWORD_RESET_CONFIRM',
      rawToken,
      context,
      10,
      900,
    );
    const candidate = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
    });
    if (!candidate || candidate.consumedAt || candidate.expiresAt <= new Date())
      throw new UnauthorizedException('Reset token is invalid or expired');
    // Hash outside the row-lock transaction, only after establishing validity.
    // The locked recheck below handles expiry/reuse during hashing.
    const passwordHash = await this.passwords.hash(newPassword);
    const result = await this.prisma.$transaction(async (tx) => {
      const token = await tx.passwordResetToken.findUnique({
        where: { tokenHash },
      });
      if (!token) return null;
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "PasswordResetToken"
         WHERE "id" = ${token.id}::uuid FOR UPDATE
      `);
      const locked = await tx.passwordResetToken.findUniqueOrThrow({
        where: { id: token.id },
      });
      if (locked.consumedAt || locked.expiresAt <= new Date()) return null;
      await tx.passwordResetToken.update({
        where: { id: locked.id },
        data: { consumedAt: new Date() },
      });
      await tx.adminUser.update({
        where: { id: locked.adminUserId },
        data: { passwordHash },
      });
      await tx.authSession.updateMany({
        where: { adminUserId: locked.adminUserId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.recordWith(tx, {
        eventType: 'PASSWORD_RESET_SUCCEEDED',
        actorSubjectType: 'ADMIN',
        actorAdminUserId: locked.adminUserId,
        context,
      });
      return locked.adminUserId;
    });
    if (!result) {
      throw new UnauthorizedException('Reset token is invalid or expired');
    }
    return { reset: true };
  }

  private async limitPasswordReset(
    kind: 'PASSWORD_RESET_REQUEST' | 'PASSWORD_RESET_CONFIRM',
    identifier: string,
    context: RequestContext,
    maximum: number,
    windowSeconds: number,
  ) {
    const identifierHash = this.tokens.hashRateLimitValue(
      `${kind}:${identifier}`,
    );
    const ipHash = this.tokens.hashRateLimitValue(
      context.ipAddress ?? 'unknown',
    );
    const lockIdentifier = Buffer.from(identifierHash).toString('hex');
    const lockIp = `${kind}:${Buffer.from(ipHash).toString('hex')}`;
    // Use the existing persistent attempt ledger and ordered PostgreSQL advisory
    // locks, so concurrent application instances enforce the same thresholds.
    const allowed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        WITH "keys"("key") AS (VALUES
          (hashtextextended(${lockIdentifier}, 30)),
          (hashtextextended(${lockIp}, 31))),
        "ordered" AS MATERIALIZED (SELECT "key" FROM "keys" ORDER BY "key"),
        "locked" AS MATERIALIZED (SELECT pg_advisory_xact_lock("key") FROM "ordered")
        SELECT count(*)::integer FROM "locked"
      `);
      const createdAt = { gte: new Date(Date.now() - windowSeconds * 1000) };
      const [byIdentifier, byIp] = await Promise.all([
        tx.authAttempt.count({ where: { kind, identifierHash, createdAt } }),
        tx.authAttempt.count({ where: { kind, ipHash, createdAt } }),
      ]);
      if (byIdentifier >= maximum || byIp >= maximum * 5) return false;
      await tx.authAttempt.create({
        data: { kind, identifierHash, ipHash, succeeded: false },
      });
      return true;
    });
    if (!allowed)
      throw new HttpException(
        'Recovery attempt limit exceeded. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
  }

  async changePassword(
    principal: AuthenticatedPrincipal,
    currentPassword: string,
    newPassword: string,
    context: RequestContext,
  ): Promise<{ changed: true; otherSessionsRevoked: true }> {
    const admin = await this.prisma.adminUser.findUniqueOrThrow({
      where: { id: principal.subjectId },
    });
    if (!(await this.passwords.verify(admin.passwordHash, currentPassword))) {
      throw new UnauthorizedException('Invalid authentication credentials');
    }
    const passwordHash = await this.passwords.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.adminUser.update({
        where: { id: admin.id },
        data: { passwordHash },
      });
      await tx.authSession.updateMany({
        where: {
          adminUserId: admin.id,
          id: { not: principal.sessionId },
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      await this.audit.recordWith(tx, {
        eventType: 'PASSWORD_CHANGED',
        actorSubjectType: 'ADMIN',
        actorAdminUserId: admin.id,
        sessionId: principal.sessionId,
        context,
      });
    });
    return { changed: true, otherSessionsRevoked: true };
  }

  async me(
    principal: AuthenticatedPrincipal,
    profile: AdminProfile | undefined,
  ): Promise<AdminProfile> {
    // This snapshot belongs to this guarded request, never a permission cache.
    if (
      principal.subjectType !== 'ADMIN' ||
      !profile ||
      profile.id !== principal.subjectId
    ) {
      throw new UnauthorizedException('Authenticated profile is unavailable');
    }
    return profile;
  }
}
