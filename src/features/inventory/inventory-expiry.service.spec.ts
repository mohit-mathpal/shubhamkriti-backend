import { InventoryExpiryService } from './inventory-expiry.service.js';
import { InventoryService } from './inventory.service.js';

describe('InventoryExpiryService', () => {
  function createSubject(
    results: Array<{
      inspectedCount: number;
      expiredCount: number;
      skippedCount: number;
      failedReservationIds?: string[];
    }>,
  ) {
    const expireReservationBatch = vi.fn();
    for (const result of results) {
      expireReservationBatch.mockResolvedValueOnce(result);
    }
    const inventoryService = {
      expireReservationBatch,
    } as unknown as InventoryService;

    return {
      service: new InventoryExpiryService(inventoryService),
      expireReservationBatch,
    };
  }

  it('returns an empty summary when there are no eligible reservations', async () => {
    const { service } = createSubject([
      { inspectedCount: 0, expiredCount: 0, skippedCount: 0 },
    ]);

    await expect(service.expireEligibleReservations(100, 10)).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 0,
        expiredCount: 0,
        skippedCount: 0,
        batchCount: 0,
        safetyLimitReached: false,
      }),
    );
  });

  it('aggregates batch summaries until a partial batch is returned', async () => {
    const { service, expireReservationBatch } = createSubject([
      { inspectedCount: 2, expiredCount: 2, skippedCount: 0 },
      { inspectedCount: 1, expiredCount: 0, skippedCount: 1 },
    ]);

    await expect(service.expireEligibleReservations(2, 5)).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 3,
        expiredCount: 2,
        skippedCount: 1,
        batchCount: 2,
        safetyLimitReached: false,
      }),
    );
    expect(expireReservationBatch).toHaveBeenCalledTimes(2);
    expect(expireReservationBatch).toHaveBeenNthCalledWith(1, 2, []);
    expect(expireReservationBatch).toHaveBeenNthCalledWith(2, 2, []);
  });

  it('stops at the configured maximum batch count', async () => {
    const { service, expireReservationBatch } = createSubject([
      { inspectedCount: 2, expiredCount: 2, skippedCount: 0 },
      { inspectedCount: 2, expiredCount: 2, skippedCount: 0 },
    ]);

    await expect(service.expireEligibleReservations(2, 1)).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 2,
        expiredCount: 2,
        batchCount: 1,
        safetyLimitReached: true,
      }),
    );
    expect(expireReservationBatch).toHaveBeenCalledOnce();
  });

  it('does not retry a failed reservation again during the same run', async () => {
    const failedReservationId = '6e8a7656-c30e-4ef1-832f-9a76ca29c824';
    const { service, expireReservationBatch } = createSubject([
      {
        inspectedCount: 1,
        expiredCount: 0,
        skippedCount: 1,
        failedReservationIds: [failedReservationId],
      },
      { inspectedCount: 1, expiredCount: 1, skippedCount: 0 },
      { inspectedCount: 0, expiredCount: 0, skippedCount: 0 },
    ]);

    await expect(service.expireEligibleReservations(1, 3)).resolves.toEqual(
      expect.objectContaining({
        inspectedCount: 2,
        expiredCount: 1,
        skippedCount: 1,
        batchCount: 2,
      }),
    );
    expect(expireReservationBatch).toHaveBeenNthCalledWith(1, 1, []);
    expect(expireReservationBatch).toHaveBeenNthCalledWith(2, 1, [
      failedReservationId,
    ]);
    expect(expireReservationBatch).toHaveBeenNthCalledWith(3, 1, [
      failedReservationId,
    ]);
  });

  it.each([
    [0, 1, 'batch size'],
    [1, 0, 'maximum batches'],
    [1.5, 1, 'batch size'],
  ])(
    'rejects invalid limits (%s, %s)',
    async (batchSize, maxBatches, expectedMessage) => {
      const { service } = createSubject([]);

      await expect(
        service.expireEligibleReservations(batchSize, maxBatches),
      ).rejects.toThrow(expectedMessage);
    },
  );
});
