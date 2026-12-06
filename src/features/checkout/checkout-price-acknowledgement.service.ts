import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import { Prisma } from '../../generated/prisma/client.js';
import { CheckoutException } from './checkout.errors.js';

type CheckoutTransaction = Prisma.TransactionClient;

interface AcknowledgementRow {
  pricingHash: Uint8Array;
}

interface AcknowledgementExpiryRow {
  expiresAtIso: string;
}

export interface PriceAcknowledgement {
  token: string;
  expiresAt: string;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

@Injectable()
export class CheckoutPriceAcknowledgementService {
  constructor(
    private readonly config: ConfigService<EnvironmentVariables, true>,
  ) {}

  async issue(
    tx: CheckoutTransaction,
    cartId: string,
    snapshot: unknown,
  ): Promise<PriceAcknowledgement> {
    const token = randomBytes(32).toString('base64url');
    const tokenHash = this.hash(token);
    const pricingHash = this.snapshotHash(snapshot);
    const ttlMinutes = this.config.getOrThrow<number>(
      'CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES',
    );
    const rows = await tx.$queryRaw<AcknowledgementExpiryRow[]>(Prisma.sql`
      INSERT INTO "CheckoutPriceAcknowledgement" (
        "id", "cartId", "tokenHash", "pricingHash", "expiresAt", "createdAt"
      ) VALUES (
        ${randomUUID()}::uuid, ${cartId}::uuid, ${tokenHash}, ${pricingHash},
        CURRENT_TIMESTAMP + (${ttlMinutes} * interval '1 minute'),
        CURRENT_TIMESTAMP
      )
      RETURNING to_char(
        "expiresAt" AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
      ) AS "expiresAtIso"
    `);
    return { token, expiresAt: rows[0]!.expiresAtIso };
  }

  async matches(
    tx: CheckoutTransaction,
    cartId: string,
    token: string,
    snapshot: unknown,
  ): Promise<boolean> {
    if (!TOKEN_PATTERN.test(token)) {
      this.invalid();
    }
    const rows = await tx.$queryRaw<AcknowledgementRow[]>(Prisma.sql`
      SELECT "pricingHash"
        FROM "CheckoutPriceAcknowledgement"
       WHERE "tokenHash" = ${this.hash(token)}
         AND "cartId" = ${cartId}::uuid
         AND "expiresAt" > CURRENT_TIMESTAMP
       FOR UPDATE
    `);
    const acknowledgement = rows[0];
    if (!acknowledgement) {
      this.invalid();
    }
    const currentHash = this.snapshotHash(snapshot);
    const acknowledgedHash = Buffer.from(acknowledgement.pricingHash);
    return (
      acknowledgedHash.length === currentHash.length &&
      timingSafeEqual(acknowledgedHash, currentHash)
    );
  }

  private snapshotHash(snapshot: unknown): Buffer {
    return this.hash(this.canonicalJson(snapshot));
  }

  private canonicalJson(value: unknown): string {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map((item) => this.canonicalJson(item)).join(',')}]`;
    }
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${this.canonicalJson(record[key])}`)
      .join(',')}}`;
  }

  private hash(value: string): Buffer {
    return createHash('sha256').update(value, 'utf8').digest();
  }

  private invalid(): never {
    throw new CheckoutException(
      'INVALID_PRICE_ACKNOWLEDGEMENT',
      'Price acknowledgement is invalid, expired, or belongs to another cart',
      HttpStatus.CONFLICT,
    );
  }
}
