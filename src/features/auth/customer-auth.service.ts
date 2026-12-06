import {
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from './audit.service.js';
import { normalizeName, normalizePhone } from './normalization.js';
import { OtpService } from './otp.service.js';
import { RegistrationGrantService } from './registration-grant.service.js';
import { SessionService } from './session.service.js';
import type { RequestContext } from './auth.types.js';

@Injectable()
export class CustomerAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly registrationGrants: RegistrationGrantService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  requestOtp(
    phoneNumber: string,
    purpose: 'LOGIN' | 'REGISTER',
    context: RequestContext,
  ) {
    return this.otp.request(phoneNumber, purpose, context);
  }

  async verifyLoginOtp(
    phoneNumber: string,
    otp: string,
    context: RequestContext,
  ) {
    const normalized = await this.otp.verify(
      phoneNumber,
      otp,
      'LOGIN',
      context,
    );
    const account = await this.prisma.customerAccount.findUnique({
      where: { phoneNumber: normalized },
      include: { customer: { select: { status: true } } },
    });
    if (!account) {
      return {
        authenticated: false as const,
        registrationRequired: true as const,
      };
    }
    if (account.status !== 'ACTIVE' || account.customer.status !== 'ACTIVE') {
      await this.audit.record({
        eventType: 'CUSTOMER_LOGIN_FAILED',
        actorSubjectType: 'CUSTOMER',
        actorCustomerAccountId: account.id,
        context,
        metadata: { reason: 'ACCOUNT_NOT_ACTIVE' },
      });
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
      )),
    };
  }

  async verifyOtp(
    phoneNumber: string,
    otp: string,
    purpose: 'LOGIN' | 'REGISTER',
    context: RequestContext,
  ) {
    if (purpose === 'LOGIN') {
      return this.verifyLoginOtp(phoneNumber, otp, context);
    }
    const normalized = await this.otp.verify(
      phoneNumber,
      otp,
      'REGISTER',
      context,
    );
    return {
      authenticated: false as const,
      registrationRequired: true as const,
      ...(await this.registrationGrants.issue(normalized)),
    };
  }

  async register(
    input: {
      phoneNumber: string;
      registrationGrant: string;
      firstName: string;
      lastName: string;
    },
    context: RequestContext,
  ) {
    const phoneNumber = normalizePhone(input.phoneNumber);
    let account: { id: string };
    try {
      account = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`
          WITH lock_acquired AS (
            SELECT pg_advisory_xact_lock(hashtextextended(${phoneNumber}, 2))
          ) SELECT true AS "locked" FROM lock_acquired
        `);
        await this.registrationGrants.consumeInTransaction(
          tx,
          input.registrationGrant,
          phoneNumber,
        );
        if (await tx.customerAccount.findUnique({ where: { phoneNumber } })) {
          throw new ConflictException('A login account already exists');
        }
        const customer = await tx.customer.create({
          data: {
            firstName: normalizeName(input.firstName, 'First name'),
            lastName: normalizeName(input.lastName, 'Last name'),
            phone: phoneNumber,
            phoneVerifiedAt: new Date(),
          },
        });
        const created = await tx.customerAccount.create({
          data: { customerId: customer.id, phoneNumber },
          select: { id: true },
        });
        await this.audit.recordWith(tx, {
          eventType: 'CUSTOMER_ACCOUNT_CREATED',
          actorSubjectType: 'CUSTOMER',
          actorCustomerAccountId: created.id,
          context,
          targetType: 'CUSTOMER',
          targetId: customer.id,
        });
        return created;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('A login account already exists');
      }
      throw error;
    }
    return {
      authenticated: true as const,
      ...(await this.sessions.create(
        { subjectId: account.id, subjectType: 'CUSTOMER' },
        context,
      )),
    };
  }

  refresh(refreshToken: string, context: RequestContext) {
    return this.sessions.refresh(refreshToken, 'CUSTOMER', context);
  }

  async me(accountId: string) {
    const account = await this.prisma.customerAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: {
        id: true,
        phoneNumber: true,
        loginEmail: true,
        status: true,
        createdAt: true,
        lastLoginAt: true,
        customer: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            phone: true,
            status: true,
          },
        },
      },
    });
    return {
      accountId: account.id,
      phoneNumber: account.phoneNumber,
      loginEmail: account.loginEmail,
      status: account.status,
      createdAt: account.createdAt.toISOString(),
      lastLoginAt: account.lastLoginAt?.toISOString() ?? null,
      customer: account.customer,
    };
  }
}
