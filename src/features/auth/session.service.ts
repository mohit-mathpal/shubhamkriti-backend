import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from './audit.service.js';
import type {
  AuthSubjectType,
  RequestContext,
  TokenPair,
} from './auth.types.js';
import { TokenService } from './token.service.js';
import { isSupportedStaffRole } from './rbac.constants.js';

interface SessionSubject {
  subjectId: string;
  subjectType: AuthSubjectType;
}

export interface SessionResult extends TokenPair {
  sessionId: string;
}

@Injectable()
export class SessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async create(
    subject: SessionSubject,
    context: RequestContext,
    expectedPasswordHash?: string,
  ): Promise<SessionResult> {
    const refreshToken = this.tokens.generateOpaqueToken();
    const expiresAt = this.refreshExpiry();
    const session = await this.prisma.$transaction(async (tx) => {
      if (subject.subjectType === 'CUSTOMER' && expectedPasswordHash) {
        // Serialize password authentication with reset/revocation. A password
        // checked before a reset cannot create a fresh session after that reset.
        const rows = await tx.$queryRaw<
          Array<{ passwordHash: string | null }>
        >(Prisma.sql`
          SELECT "passwordHash" FROM "CustomerAccount" WHERE "id" = ${subject.subjectId}::uuid AND "status" = 'ACTIVE' FOR UPDATE
        `);
        if (rows[0]?.passwordHash !== expectedPasswordHash)
          throw new UnauthorizedException('Invalid authentication credentials');
      }
      const created = await tx.authSession.create({
        data: {
          subjectType: subject.subjectType,
          adminUserId:
            subject.subjectType === 'ADMIN' ? subject.subjectId : null,
          customerAccountId:
            subject.subjectType === 'CUSTOMER' ? subject.subjectId : null,
          refreshTokenHash: this.tokens.hashOpaqueToken(refreshToken),
          tokenFamilyId: randomUUID(),
          deviceInfo: context.deviceInfo,
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
          expiresAt,
        },
      });
      await this.audit.recordWith(tx, {
        eventType: 'SESSION_CREATED',
        actorSubjectType: subject.subjectType,
        actorAdminUserId:
          subject.subjectType === 'ADMIN' ? subject.subjectId : undefined,
        actorCustomerAccountId:
          subject.subjectType === 'CUSTOMER' ? subject.subjectId : undefined,
        sessionId: created.id,
        context,
      });
      return created;
    });
    return this.pair(
      session.id,
      session.sessionIdentifier,
      subject,
      refreshToken,
      expiresAt,
    );
  }

  async refresh(
    refreshToken: string,
    expectedType: AuthSubjectType,
    context: RequestContext,
  ): Promise<SessionResult> {
    const suppliedHash = this.tokens.hashOpaqueToken(refreshToken);
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.authSession.findUnique({
        where: { refreshTokenHash: suppliedHash },
        select: { id: true },
      });
      const rotated = current
        ? null
        : await tx.rotatedRefreshToken.findUnique({
            where: { tokenHash: suppliedHash },
            select: { sessionId: true },
          });
      const sessionId = current?.id ?? rotated?.sessionId;
      if (!sessionId) return { kind: 'invalid' as const };

      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "AuthSession"
         WHERE "id" = ${sessionId}::uuid
         FOR UPDATE
      `);
      const session = await tx.authSession.findUniqueOrThrow({
        where: { id: sessionId },
        include: {
          adminUser: {
            select: {
              status: true,
              roles: { select: { role: { select: { code: true } } } },
            },
          },
          customerAccount: { select: { status: true } },
        },
      });
      const isCurrent = Buffer.from(session.refreshTokenHash).equals(
        Buffer.from(suppliedHash),
      );
      if (!isCurrent) {
        const wasRotated = await tx.rotatedRefreshToken.findUnique({
          where: { tokenHash: suppliedHash },
          select: { id: true },
        });
        if (!wasRotated) return { kind: 'invalid' as const };
        await tx.authSession.updateMany({
          where: { tokenFamilyId: session.tokenFamilyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await this.audit.recordWith(tx, {
          eventType: 'REFRESH_TOKEN_REUSE_DETECTED',
          actorSubjectType: session.subjectType,
          actorAdminUserId: session.adminUserId ?? undefined,
          actorCustomerAccountId: session.customerAccountId ?? undefined,
          sessionId: session.id,
          context,
        });
        return { kind: 'reuse' as const };
      }

      const status =
        session.subjectType === 'ADMIN'
          ? session.adminUser?.status
          : session.customerAccount?.status;
      if (
        session.subjectType !== expectedType ||
        (expectedType === 'ADMIN' &&
          !session.adminUser?.roles.some(({ role }) =>
            isSupportedStaffRole(role.code),
          )) ||
        status !== 'ACTIVE' ||
        session.revokedAt ||
        session.expiresAt <= new Date()
      ) {
        return { kind: 'invalid' as const };
      }

      const nextToken = this.tokens.generateOpaqueToken();
      const nextHash = this.tokens.hashOpaqueToken(nextToken);
      await tx.rotatedRefreshToken.create({
        data: { sessionId: session.id, tokenHash: session.refreshTokenHash },
      });
      await tx.authSession.update({
        where: { id: session.id },
        data: {
          refreshTokenHash: nextHash,
          lastUsedAt: new Date(),
          ipAddress: context.ipAddress,
          userAgent: context.userAgent,
        },
      });
      return {
        kind: 'rotated' as const,
        session,
        nextToken,
      };
    });

    if (result.kind !== 'rotated') {
      throw new UnauthorizedException(
        result.kind === 'reuse'
          ? 'Refresh token reuse detected; sign in again'
          : 'Invalid authentication credentials',
      );
    }
    const subject: SessionSubject = {
      subjectId:
        result.session.subjectType === 'ADMIN'
          ? result.session.adminUserId!
          : result.session.customerAccountId!,
      subjectType: result.session.subjectType,
    };
    return this.pair(
      result.session.id,
      result.session.sessionIdentifier,
      subject,
      result.nextToken,
      result.session.expiresAt,
    );
  }

  async revokeCurrent(
    sessionId: string,
    subject: SessionSubject,
    context: RequestContext,
  ): Promise<void> {
    await this.revokeWhere(
      { id: sessionId, ...this.subjectWhere(subject) },
      subject,
      context,
    );
  }

  async revokeAll(
    subject: SessionSubject,
    context: RequestContext,
    exceptSessionId?: string,
  ): Promise<number> {
    const result = await this.prisma.authSession.updateMany({
      where: {
        ...this.subjectWhere(subject),
        revokedAt: null,
        ...(exceptSessionId ? { id: { not: exceptSessionId } } : {}),
      },
      data: { revokedAt: new Date() },
    });
    await this.audit.record({
      eventType: 'SESSIONS_REVOKED_ALL',
      actorSubjectType: subject.subjectType,
      actorAdminUserId:
        subject.subjectType === 'ADMIN' ? subject.subjectId : undefined,
      actorCustomerAccountId:
        subject.subjectType === 'CUSTOMER' ? subject.subjectId : undefined,
      context,
      metadata: {
        count: result.count,
        currentSessionPreserved: !!exceptSessionId,
      },
    });
    return result.count;
  }

  async revokeByIdentifier(
    sessionIdentifier: string,
    subject: SessionSubject,
    context: RequestContext,
  ): Promise<void> {
    await this.revokeWhere(
      { sessionIdentifier, ...this.subjectWhere(subject) },
      subject,
      context,
    );
  }

  async list(subject: SessionSubject) {
    const now = new Date();
    const sessions = await this.prisma.authSession.findMany({
      where: {
        ...this.subjectWhere(subject),
        revokedAt: null,
        expiresAt: { gt: now },
      },
      orderBy: { lastUsedAt: 'desc' },
      select: {
        sessionIdentifier: true,
        deviceInfo: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
        lastUsedAt: true,
        expiresAt: true,
      },
    });
    return sessions.map((session) => ({
      sessionId: session.sessionIdentifier,
      deviceInfo: session.deviceInfo,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt.toISOString(),
      lastUsedAt: session.lastUsedAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
    }));
  }

  private async revokeWhere(
    where: Prisma.AuthSessionWhereInput,
    subject: SessionSubject,
    context: RequestContext,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const session = await tx.authSession.findFirst({ where });
      if (!session || session.revokedAt) return;
      await tx.authSession.update({
        where: { id: session.id },
        data: { revokedAt: new Date() },
      });
      await this.audit.recordWith(tx, {
        eventType: 'SESSION_REVOKED',
        actorSubjectType: subject.subjectType,
        actorAdminUserId:
          subject.subjectType === 'ADMIN' ? subject.subjectId : undefined,
        actorCustomerAccountId:
          subject.subjectType === 'CUSTOMER' ? subject.subjectId : undefined,
        sessionId: session.id,
        context,
      });
    });
  }

  private pair(
    sessionId: string,
    publicSessionId: string,
    subject: SessionSubject,
    refreshToken: string,
    expiresAt: Date,
  ): SessionResult {
    return {
      sessionId: publicSessionId,
      accessToken: this.tokens.createAccessToken({
        subjectId: subject.subjectId,
        subjectType: subject.subjectType,
        sessionId,
      }),
      accessTokenExpiresInSeconds: this.config.getOrThrow<number>(
        'ACCESS_TOKEN_TTL_SECONDS',
      ),
      refreshToken,
      refreshTokenExpiresAt: expiresAt.toISOString(),
    };
  }

  private subjectWhere(subject: SessionSubject): Prisma.AuthSessionWhereInput {
    return subject.subjectType === 'ADMIN'
      ? { subjectType: 'ADMIN', adminUserId: subject.subjectId }
      : { subjectType: 'CUSTOMER', customerAccountId: subject.subjectId };
  }

  private refreshExpiry(): Date {
    const days = this.config.getOrThrow<number>('REFRESH_TOKEN_TTL_DAYS');
    return new Date(Date.now() + days * 86_400_000);
  }
}
