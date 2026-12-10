import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PasswordService } from './password.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';
import { AuditService } from './audit.service.js';
import {
  PASSWORD_RESET_DELIVERY,
  type PasswordResetDelivery,
} from './delivery.service.js';
import {
  normalizeEmail,
  normalizeName,
  normalizePhone,
} from './normalization.js';
import type { RequestContext } from './auth.types.js';

@Injectable()
export class CustomerPasswordService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @Inject(PASSWORD_RESET_DELIVERY)
    private readonly delivery: PasswordResetDelivery,
  ) {}

  // Persistent, domain-separated limits serialize competing workers by identifier/IP.
  private async limit(
    kind: string,
    identifier: string,
    context: RequestContext,
    maximum: number,
    seconds = 900,
  ) {
    const identifierHash = this.tokens.hashRateLimitValue(
      `${kind}:${identifier}`,
    );
    const ipHash = this.tokens.hashRateLimitValue(
      context.ipAddress ?? 'unknown',
    );
    const keys = [
      Buffer.from(identifierHash).toString('hex'),
      `${kind}:${Buffer.from(ipHash).toString('hex')}`,
    ];
    const allowed = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`WITH keys(k) AS (VALUES (hashtextextended(${keys[0]}, 50)), (hashtextextended(${keys[1]}, 50))),
        ordered AS MATERIALIZED (SELECT k FROM keys ORDER BY k),
        locked AS MATERIALIZED (SELECT pg_advisory_xact_lock(k) FROM ordered) SELECT count(*)::int FROM locked`);
      const createdAt = { gte: new Date(Date.now() - seconds * 1000) };
      const [a, b] = await Promise.all([
        tx.authAttempt.count({ where: { kind, identifierHash, createdAt } }),
        tx.authAttempt.count({ where: { kind, ipHash, createdAt } }),
      ]);
      if (a >= maximum || b >= maximum * 5) return false;
      await tx.authAttempt.create({
        data: { kind, identifierHash, ipHash, succeeded: false },
      });
      return true;
    });
    if (!allowed)
      throw new HttpException(
        'Too many attempts. Please try again later.',
        429,
      );
  }

  async register(
    input: {
      email: string;
      password: string;
      firstName: string;
      lastName: string;
      phoneNumber: string;
    },
    context: RequestContext,
  ) {
    const loginEmail = normalizeEmail(input.email);
    const phone = normalizePhone(input.phoneNumber);
    await this.limit('CUSTOMER_REGISTER', loginEmail, context, 5, 3600);
    const passwordHash = await this.passwords.hash(input.password);
    let account: { id: string };
    try {
      account = await this.prisma.$transaction(async (tx) => {
        // Never attach a contact-matching Customer or reserve an unverified OTP phone.
        const customer = await tx.customer.create({
          data: {
            firstName: normalizeName(input.firstName, 'First name'),
            lastName: normalizeName(input.lastName, 'Last name'),
            email: loginEmail,
            phone,
          },
        });
        const created = await tx.customerAccount.create({
          data: { customerId: customer.id, loginEmail, passwordHash },
          select: { id: true },
        });
        await this.audit.recordWith(tx, {
          eventType: 'CUSTOMER_ACCOUNT_CREATED',
          actorSubjectType: 'CUSTOMER',
          actorCustomerAccountId: created.id,
          context,
        });
        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException(
          'Account creation could not be completed. Try signing in or recovering access.',
        );
      throw error;
    }
    return {
      authenticated: true as const,
      ...(await this.sessions.create(
        { subjectId: account.id, subjectType: 'CUSTOMER' },
        context,
        passwordHash,
      )),
    };
  }

  async login(emailInput: string, password: string, context: RequestContext) {
    const loginEmail = normalizeEmail(emailInput);
    await this.limit('CUSTOMER_PASSWORD_LOGIN', loginEmail, context, 10);
    const account = await this.prisma.customerAccount.findUnique({
      where: { loginEmail },
      include: { customer: { select: { status: true } } },
    });
    const valid = await this.passwords.verifyOrDummy(
      account?.passwordHash ?? undefined,
      password,
    );
    if (
      !valid ||
      !account ||
      account.status !== 'ACTIVE' ||
      account.customer.status !== 'ACTIVE'
    ) {
      await this.audit.record({ eventType: 'CUSTOMER_LOGIN_FAILED', context });
      throw new UnauthorizedException('Invalid authentication credentials');
    }
    await this.prisma.customerAccount.update({
      where: { id: account.id },
      data: { lastLoginAt: new Date() },
    });
    await this.audit.record({
      eventType: 'CUSTOMER_LOGIN_SUCCEEDED',
      actorSubjectType: 'CUSTOMER',
      actorCustomerAccountId: account.id,
      context,
    });
    return {
      authenticated: true as const,
      ...(await this.sessions.create(
        { subjectId: account.id, subjectType: 'CUSTOMER' },
        context,
        account.passwordHash!,
      )),
    };
  }

  async forgotPassword(emailInput: string, context: RequestContext) {
    const loginEmail = normalizeEmail(emailInput);
    this.delivery.assertAvailable('customer');
    await this.limit('CUSTOMER_RESET_REQUEST', loginEmail, context, 5, 3600);
    const account = await this.prisma.customerAccount.findUnique({
      where: { loginEmail },
      include: { customer: { select: { status: true } } },
    });
    if (account?.status === 'ACTIVE' && account.customer.status === 'ACTIVE') {
      const raw = this.tokens.generateOpaqueToken();
      const reset = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "CustomerAccount" WHERE "id" = ${account.id}::uuid FOR UPDATE`,
        );
        await tx.customerPasswordResetToken.updateMany({
          where: { customerAccountId: account.id, consumedAt: null },
          data: { consumedAt: new Date() },
        });
        return tx.customerPasswordResetToken.create({
          data: {
            customerAccountId: account.id,
            tokenHash: this.tokens.hashOpaqueToken(raw),
            expiresAt: new Date(
              Date.now() +
                this.config.getOrThrow<number>('PASSWORD_RESET_TTL_SECONDS') *
                  1000,
            ),
          },
        });
      });
      try {
        await this.delivery.deliver(loginEmail, raw, 'customer');
      } catch {
        await this.prisma.customerPasswordResetToken.update({
          where: { id: reset.id },
          data: { consumedAt: new Date() },
        });
        await this.audit.record({
          eventType: 'CUSTOMER_RESET_DELIVERY_FAILED',
          context,
        });
      }
    }
    await this.audit.record({ eventType: 'CUSTOMER_RESET_REQUESTED', context });
    return { accepted: true as const };
  }

  async resetPassword(raw: string, password: string, context: RequestContext) {
    await this.limit('CUSTOMER_RESET_CONFIRM', raw, context, 10);
    const tokenHash = this.tokens.hashOpaqueToken(raw);
    const candidate = await this.prisma.customerPasswordResetToken.findUnique({
      where: { tokenHash },
    });
    if (!candidate || candidate.consumedAt || candidate.expiresAt <= new Date())
      throw new UnauthorizedException('Reset token is invalid or expired');
    const passwordHash = await this.passwords.hash(password);
    const succeeded = await this.prisma.$transaction(async (tx) => {
      // Same account lock as issuance: serializes reset, new issuance, and concurrent consumption.
      await tx.$queryRaw(
        Prisma.sql`SELECT "id" FROM "CustomerAccount" WHERE "id" = ${candidate.customerAccountId}::uuid FOR UPDATE`,
      );
      const consumed = await tx.customerPasswordResetToken.updateMany({
        where: {
          id: candidate.id,
          consumedAt: null,
          expiresAt: { gt: new Date() },
          customerAccount: { status: 'ACTIVE', customer: { status: 'ACTIVE' } },
        },
        data: { consumedAt: new Date() },
      });
      if (consumed.count !== 1) return false;
      await tx.customerAccount.update({
        where: { id: candidate.customerAccountId },
        data: { passwordHash },
      });
      await tx.customerPasswordResetToken.updateMany({
        where: {
          customerAccountId: candidate.customerAccountId,
          consumedAt: null,
        },
        data: { consumedAt: new Date() },
      });
      await tx.authSession.updateMany({
        where: {
          customerAccountId: candidate.customerAccountId,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
      await this.audit.recordWith(tx, {
        eventType: 'CUSTOMER_PASSWORD_RESET_SUCCEEDED',
        actorSubjectType: 'CUSTOMER',
        actorCustomerAccountId: candidate.customerAccountId,
        context,
      });
      return true;
    });
    if (!succeeded)
      throw new UnauthorizedException('Reset token is invalid or expired');
    return { reset: true as const };
  }
}
