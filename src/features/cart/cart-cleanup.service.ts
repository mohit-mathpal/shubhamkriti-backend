import { Injectable } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

interface ExpiredCartRow {
  id: string;
}

export interface CartCleanupSummary {
  deletedCount: number;
  batchCount: number;
  durationMs: number;
  safetyLimitReached: boolean;
}

@Injectable()
export class CartCleanupService {
  constructor(private readonly prisma: PrismaService) {}

  async cleanupExpiredCarts(
    batchSize: number,
    maxBatches: number,
  ): Promise<CartCleanupSummary> {
    this.assertPositiveInteger(batchSize, 'batch size');
    this.assertPositiveInteger(maxBatches, 'maximum batches');
    const startedAt = performance.now();
    let deletedCount = 0;
    let batchCount = 0;
    let lastBatchWasFull = false;

    while (batchCount < maxBatches) {
      const deleted = await this.prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<ExpiredCartRow[]>(Prisma.sql`
            SELECT "id"
              FROM "Cart"
             WHERE "status" = 'ACTIVE'
               AND "expiresAt" <= CURRENT_TIMESTAMP
             ORDER BY "expiresAt", "id"
             LIMIT ${batchSize}
             FOR UPDATE SKIP LOCKED
          `);
          if (rows.length === 0) {
            return 0;
          }
          const identifiers = rows.map((row) => row.id);
          // Item deletion requires its ACTIVE parent to still exist. Deleting
          // the parent first would make the cascade fail the immutability trigger.
          await tx.cartItem.deleteMany({
            where: { cartId: { in: identifiers } },
          });
          const result = await tx.cart.deleteMany({
            where: { id: { in: identifiers } },
          });
          return result.count;
        },
        { maxWait: 5_000, timeout: 60_000 },
      );

      if (deleted === 0) {
        break;
      }
      batchCount += 1;
      deletedCount += deleted;
      lastBatchWasFull = deleted === batchSize;
      if (!lastBatchWasFull) {
        break;
      }
    }

    return {
      deletedCount,
      batchCount,
      durationMs: Math.round(performance.now() - startedAt),
      safetyLimitReached: batchCount === maxBatches && lastBatchWasFull,
    };
  }

  private assertPositiveInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`Cart cleanup ${name} must be positive`);
    }
  }
}
