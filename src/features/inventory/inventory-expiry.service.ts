import { Injectable } from '@nestjs/common';
import { performance } from 'node:perf_hooks';
import { InventoryService } from './inventory.service.js';

export interface InventoryExpiryRunSummary {
  inspectedCount: number;
  expiredCount: number;
  skippedCount: number;
  batchCount: number;
  durationMs: number;
  safetyLimitReached: boolean;
}

@Injectable()
export class InventoryExpiryService {
  constructor(private readonly inventoryService: InventoryService) {}

  async expireEligibleReservations(
    batchSize: number,
    maxBatches: number,
  ): Promise<InventoryExpiryRunSummary> {
    this.assertPositiveInteger(batchSize, 'batch size');
    this.assertPositiveInteger(maxBatches, 'maximum batches');

    const startedAt = performance.now();
    let inspectedCount = 0;
    let expiredCount = 0;
    let skippedCount = 0;
    let batchCount = 0;
    let lastBatchWasFull = false;
    const failedReservationIds = new Set<string>();

    while (batchCount < maxBatches) {
      const batch = await this.inventoryService.expireReservationBatch(
        batchSize,
        [...failedReservationIds],
      );
      if (batch.inspectedCount === 0) {
        break;
      }

      for (const reservationId of batch.failedReservationIds ?? []) {
        failedReservationIds.add(reservationId);
      }

      batchCount += 1;
      inspectedCount += batch.inspectedCount;
      expiredCount += batch.expiredCount;
      skippedCount += batch.skippedCount;
      lastBatchWasFull = batch.inspectedCount === batchSize;

      if (!lastBatchWasFull) {
        break;
      }
    }

    return {
      inspectedCount,
      expiredCount,
      skippedCount,
      batchCount,
      durationMs: Math.round(performance.now() - startedAt),
      safetyLimitReached: batchCount === maxBatches && lastBatchWasFull,
    };
  }

  private assertPositiveInteger(value: number, name: string): void {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`Inventory reservation expiry ${name} must be positive`);
    }
  }
}
