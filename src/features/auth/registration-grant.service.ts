import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { TokenService } from './token.service.js';

@Injectable()
export class RegistrationGrantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async issue(phoneNumber: string): Promise<{
    registrationGrant: string;
    registrationGrantExpiresAt: string;
  }> {
    const grant = this.tokens.generateOpaqueToken();
    const tokenHash = this.tokens.hashOpaqueToken(grant);
    const ttl = this.config.getOrThrow<number>(
      'REGISTRATION_GRANT_TTL_SECONDS',
    );
    const rows = await this.prisma.$queryRaw<Array<{ expiresAt: Date }>>(
      Prisma.sql`
        INSERT INTO "RegistrationGrant" (
          "id", "phoneNumber", "purpose", "tokenHash", "expiresAt", "createdAt"
        ) VALUES (
          ${randomUUID()}::uuid, ${phoneNumber}, 'REGISTER', ${tokenHash},
          CURRENT_TIMESTAMP + (${ttl} * interval '1 second'), CURRENT_TIMESTAMP
        )
        RETURNING "expiresAt"
      `,
    );
    return {
      registrationGrant: grant,
      registrationGrantExpiresAt: rows[0]!.expiresAt.toISOString(),
    };
  }

  async consumeInTransaction(
    tx: Prisma.TransactionClient,
    grant: string,
    phoneNumber: string,
  ): Promise<void> {
    const tokenHash = this.tokens.hashOpaqueToken(grant);
    const consumed = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      UPDATE "RegistrationGrant"
         SET "consumedAt" = CURRENT_TIMESTAMP
       WHERE "tokenHash" = ${tokenHash}
         AND "phoneNumber" = ${phoneNumber}
         AND "purpose" = 'REGISTER'
         AND "consumedAt" IS NULL
         AND "expiresAt" > CURRENT_TIMESTAMP
      RETURNING "id"
    `);
    if (consumed.length !== 1) {
      throw new UnauthorizedException(
        'Registration grant is invalid or expired',
      );
    }
  }
}
