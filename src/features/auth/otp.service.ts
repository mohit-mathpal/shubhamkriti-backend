import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomInt, randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma, type OtpPurpose } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from './audit.service.js';
import { OTP_DELIVERY, type OtpDelivery } from './delivery.service.js';
import { normalizePhone } from './normalization.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';
import type { RequestContext } from './auth.types.js';

@Injectable()
export class OtpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly password: PasswordService,
    private readonly tokens: TokenService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Inject(OTP_DELIVERY) private readonly delivery: OtpDelivery,
  ) {}

  async request(
    rawPhone: string,
    purpose: OtpPurpose,
    context: RequestContext,
  ): Promise<{ accepted: true; retryAfterSeconds: number }> {
    this.delivery.assertAvailable();
    const phoneNumber = normalizePhone(rawPhone);
    const otp = this.generateOtp();
    const otpHash = await this.password.hashSecret(otp);
    const ipHash = this.tokens.hashRateLimitValue(
      context.ipAddress ?? 'unknown',
    );
    const ipLockValue = Buffer.from(ipHash).toString('hex');
    const now = new Date();
    const hourAgo = new Date(now.getTime() - 3_600_000);
    const cooldown = this.config.getOrThrow<number>(
      'OTP_RESEND_COOLDOWN_SECONDS',
    );

    const challenge = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        WITH "lockKeys"("lockKey") AS (
          VALUES
            (hashtextextended(${phoneNumber}, 10)),
            (hashtextextended(${ipLockValue}, 11)),
            (hashtextextended(${`${phoneNumber}:${purpose}`}, 12))
        ), "orderedLocks" AS MATERIALIZED (
          SELECT "lockKey" FROM "lockKeys" ORDER BY "lockKey"
        ), "acquiredLocks" AS MATERIALIZED (
          SELECT pg_advisory_xact_lock("lockKey") FROM "orderedLocks"
        )
        SELECT count(*)::integer AS "lockCount" FROM "acquiredLocks"
      `);
      const [phoneCount, ipCount, latest] = await Promise.all([
        tx.otpChallenge.count({
          where: { phoneNumber, createdAt: { gte: hourAgo } },
        }),
        tx.otpChallenge.count({
          where: { requestIpHash: ipHash, createdAt: { gte: hourAgo } },
        }),
        tx.otpChallenge.findFirst({
          where: { phoneNumber, purpose },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        }),
      ]);
      if (
        phoneCount >=
          this.config.getOrThrow<number>('OTP_MAX_SENDS_PER_PHONE_HOUR') ||
        ipCount >= this.config.getOrThrow<number>('OTP_MAX_SENDS_PER_IP_HOUR')
      ) {
        throw this.rateLimited('OTP request limit exceeded');
      }
      if (
        latest &&
        now.getTime() - latest.createdAt.getTime() < cooldown * 1_000
      ) {
        throw this.rateLimited('OTP resend cooldown is active');
      }
      await tx.otpChallenge.updateMany({
        where: {
          phoneNumber,
          purpose,
          consumedAt: null,
          invalidatedAt: null,
        },
        data: { invalidatedAt: now },
      });
      const ttl = this.config.getOrThrow<number>('OTP_TTL_SECONDS');
      const created = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        INSERT INTO "OtpChallenge" (
          "id", "phoneNumber", "otpHash", "purpose", "expiresAt",
          "requestIpHash", "createdAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${phoneNumber}, ${otpHash},
          CAST(${purpose} AS "OtpPurpose"),
          CURRENT_TIMESTAMP + (${ttl} * interval '1 second'),
          ${ipHash}, CURRENT_TIMESTAMP
        )
        RETURNING "id"
      `);
      return created[0]!;
    });

    try {
      await this.delivery.deliver(phoneNumber, otp);
    } catch (error) {
      await this.prisma.otpChallenge.updateMany({
        where: { id: challenge.id, consumedAt: null, invalidatedAt: null },
        data: { invalidatedAt: new Date() },
      });
      throw error;
    }
    await this.audit.record({
      eventType: 'OTP_REQUESTED',
      targetType: 'PHONE_HASH',
      targetId: Buffer.from(
        this.tokens.hashRateLimitValue(phoneNumber),
      ).toString('hex'),
      context,
      metadata: { purpose },
    });
    return { accepted: true, retryAfterSeconds: cooldown };
  }

  async verify(
    rawPhone: string,
    otp: string,
    purpose: OtpPurpose,
    context: RequestContext,
  ): Promise<string> {
    this.delivery.assertAvailable();
    const phoneNumber = normalizePhone(rawPhone);
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        WITH lock_acquired AS (
          SELECT pg_advisory_xact_lock(hashtextextended(
            ${`${phoneNumber}:${purpose}`}, 12
          ))
        ) SELECT true AS "locked" FROM lock_acquired
      `);
      const challenge = await tx.otpChallenge.findFirst({
        where: {
          phoneNumber,
          purpose,
          consumedAt: null,
          invalidatedAt: null,
        },
        orderBy: { createdAt: 'desc' },
      });
      const maximum = this.config.getOrThrow<number>('OTP_MAX_ATTEMPTS');
      if (
        !challenge ||
        challenge.expiresAt <= new Date() ||
        challenge.attemptCount >= maximum
      ) {
        if (challenge && challenge.expiresAt <= new Date()) {
          await tx.otpChallenge.update({
            where: { id: challenge.id },
            data: { invalidatedAt: new Date() },
          });
        }
        return false;
      }
      const valid = await this.password.verify(challenge.otpHash, otp);
      if (!valid) {
        const nextAttempt = challenge.attemptCount + 1;
        await tx.otpChallenge.update({
          where: { id: challenge.id },
          data: {
            attemptCount: nextAttempt,
            invalidatedAt: nextAttempt >= maximum ? new Date() : undefined,
          },
        });
        return false;
      }
      const consumed = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        UPDATE "OtpChallenge" AS challenge
           SET "consumedAt" = statement_timestamp()
         WHERE challenge."id" = ${challenge.id}::uuid
           AND challenge."phoneNumber" = ${phoneNumber}
           AND challenge."purpose" = CAST(${purpose} AS "OtpPurpose")
           AND challenge."consumedAt" IS NULL
           AND challenge."invalidatedAt" IS NULL
           AND challenge."attemptCount" < ${maximum}
           AND challenge."expiresAt" > statement_timestamp()
        RETURNING challenge."id"
      `);
      return consumed.length === 1;
    });

    if (!result) {
      await this.audit.record({
        eventType: 'OTP_VERIFICATION_FAILED',
        targetType: 'PHONE_HASH',
        targetId: Buffer.from(
          this.tokens.hashRateLimitValue(phoneNumber),
        ).toString('hex'),
        context,
        metadata: { purpose },
      });
      throw new UnauthorizedException('OTP is invalid or expired');
    }
    return phoneNumber;
  }

  private generateOtp(): string {
    const length = this.config.getOrThrow<number>('OTP_LENGTH');
    return randomInt(0, 10 ** length)
      .toString()
      .padStart(length, '0');
  }

  private rateLimited(message: string): HttpException {
    return new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
