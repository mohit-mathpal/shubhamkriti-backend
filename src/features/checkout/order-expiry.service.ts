import { Injectable } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { InventoryService } from '../inventory/inventory.service.js';

interface LockedOrderRow {
  id: string;
  status: 'AWAITING_PAYMENT' | 'EXPIRED';
}

interface OrderExpiryBatch {
  inspectedCount: number;
  expiredCount: number;
  releasedReservationCount: number;
  skippedCount: number;
  failedOrderIds?: string[];
}

export interface OrderExpiryRunSummary {
  inspectedCount: number;
  expiredCount: number;
  releasedReservationCount: number;
  skippedCount: number;
  batchCount: number;
  durationMs: number;
  safetyLimitReached: boolean;
}

@Injectable()
export class OrderExpiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
  ) {}

  async expireEligibleOrders(
    batchSize: number,
    maxBatches: number,
  ): Promise<OrderExpiryRunSummary> {
    this.assertPositiveInteger(batchSize, 'batch size');
    this.assertPositiveInteger(maxBatches, 'maximum batches');
    const startedAt = performance.now();
    const failedOrderIds = new Set<string>();
    let inspectedCount = 0;
    let expiredCount = 0;
    let releasedReservationCount = 0;
    let skippedCount = 0;
    let batchCount = 0;
    let lastBatchWasFull = false;

    while (batchCount < maxBatches) {
      const batch = await this.expireOrderBatch(batchSize, [...failedOrderIds]);
      if (batch.inspectedCount === 0) break;
      for (const orderId of batch.failedOrderIds ?? []) {
        failedOrderIds.add(orderId);
      }
      batchCount += 1;
      inspectedCount += batch.inspectedCount;
      expiredCount += batch.expiredCount;
      releasedReservationCount += batch.releasedReservationCount;
      skippedCount += batch.skippedCount;
      lastBatchWasFull = batch.inspectedCount === batchSize;
      if (!lastBatchWasFull) break;
    }

    return {
      inspectedCount,
      expiredCount,
      releasedReservationCount,
      skippedCount,
      batchCount,
      durationMs: Math.round(performance.now() - startedAt),
      safetyLimitReached: batchCount === maxBatches && lastBatchWasFull,
    };
  }

  async expireOrderBatch(
    batchSize: number,
    excludedOrderIds: readonly string[] = [],
  ): Promise<OrderExpiryBatch> {
    this.assertPositiveInteger(batchSize, 'batch size');
    const attemptedOrderIds = new Set(excludedOrderIds);
    const failedOrderIds: string[] = [];
    let inspectedCount = 0;
    let expiredCount = 0;
    let releasedReservationCount = 0;

    while (inspectedCount < batchSize) {
      let selectedOrderId: string | undefined;
      try {
        const result = await this.prisma.$transaction(
          async (tx) => {
            const exclusions =
              attemptedOrderIds.size === 0
                ? Prisma.empty
                : Prisma.sql`AND o."id" NOT IN (${Prisma.join(
                    [...attemptedOrderIds].map(
                      (orderId) => Prisma.sql`${orderId}::uuid`,
                    ),
                  )})`;
            const orders = await tx.$queryRaw<LockedOrderRow[]>(Prisma.sql`
              SELECT o."id", o."status"
                FROM "Order" o
               WHERE ((
                       o."status" = 'AWAITING_PAYMENT'
                   AND o."paymentStatus" = 'UNPAID'
                   AND o."expiresAt" <= CURRENT_TIMESTAMP
                 ) OR (
                       o."status" = 'EXPIRED'
                   AND EXISTS (
                     SELECT 1
                       FROM "OrderItem" oi
                       JOIN "InventoryReservation" r
                         ON r."orderItemId" = oi."id"
                      WHERE oi."orderId" = o."id"
                        AND r."status" = 'ACTIVE'
                        AND r."expiresAt" <= CURRENT_TIMESTAMP
                   )
                 ))
                 ${exclusions}
               ORDER BY o."expiresAt", o."id"
               LIMIT 1
               FOR UPDATE SKIP LOCKED
            `);
            const order = orders[0];
            if (!order) return null;
            selectedOrderId = order.id;

            const released =
              await this.inventory.expireActiveOrderReservationsInTransaction(
                tx,
                order.id,
              );
            if (order.status === 'AWAITING_PAYMENT') {
              const updated = await tx.$executeRaw(Prisma.sql`
                UPDATE "Order"
                   SET "status" = 'EXPIRED', "updatedAt" = CURRENT_TIMESTAMP
                 WHERE "id" = ${order.id}::uuid
                   AND "status" = 'AWAITING_PAYMENT'
                   AND "paymentStatus" = 'UNPAID'
                   AND "expiresAt" <= CURRENT_TIMESTAMP
              `);
              if (updated !== 1) {
                throw new Error('Order was no longer eligible for expiry');
              }
            }
            return released;
          },
          { maxWait: 5_000, timeout: 60_000 },
        );
        if (result === null) break;
        inspectedCount += 1;
        expiredCount += 1;
        releasedReservationCount += result;
      } catch (error: unknown) {
        if (!selectedOrderId) throw error;
        inspectedCount += 1;
        attemptedOrderIds.add(selectedOrderId);
        failedOrderIds.push(selectedOrderId);
      }
    }

    const result: OrderExpiryBatch = {
      inspectedCount,
      expiredCount,
      releasedReservationCount,
      skippedCount: inspectedCount - expiredCount,
    };
    if (failedOrderIds.length > 0) result.failedOrderIds = failedOrderIds;
    return result;
  }

  private assertPositiveInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`Order expiry ${name} must be positive`);
    }
  }
}
