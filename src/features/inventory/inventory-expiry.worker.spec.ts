import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import {
  InventoryExpiryRunSummary,
  InventoryExpiryService,
} from './inventory-expiry.service.js';
import { InventoryExpiryWorker } from './inventory-expiry.worker.js';

const summary: InventoryExpiryRunSummary = {
  inspectedCount: 3,
  expiredCount: 2,
  skippedCount: 1,
  batchCount: 1,
  durationMs: 4,
  safetyLimitReached: false,
};

describe('InventoryExpiryWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createSubject(
    enabled = true,
    expireEligibleReservations = vi.fn().mockResolvedValue(summary),
  ) {
    const values: Pick<
      EnvironmentVariables,
      | 'INVENTORY_RESERVATION_EXPIRY_ENABLED'
      | 'INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS'
      | 'INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE'
      | 'INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN'
    > = {
      INVENTORY_RESERVATION_EXPIRY_ENABLED: enabled,
      INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS: 30,
      INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE: 25,
      INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN: 4,
    };
    const config = {
      getOrThrow: vi.fn((key: keyof typeof values) => values[key]),
    } as unknown as ConfigService<EnvironmentVariables, true>;
    const expiryService = {
      expireEligibleReservations,
    } as unknown as InventoryExpiryService;
    const schedulerRegistry = new SchedulerRegistry();
    const worker = new InventoryExpiryWorker(
      expiryService,
      config,
      schedulerRegistry,
    );

    return {
      worker,
      schedulerRegistry,
      expireEligibleReservations,
    };
  }

  it('does not schedule or execute when disabled', async () => {
    const { worker, schedulerRegistry, expireEligibleReservations } =
      createSubject(false);

    worker.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(schedulerRegistry.getIntervals()).toEqual([]);
    expect(schedulerRegistry.getTimeouts()).toEqual([]);
    expect(expireEligibleReservations).not.toHaveBeenCalled();
    await expect(worker.handleScheduledRun()).resolves.toBeNull();
  });

  it('runs once after startup and then at the configured interval', async () => {
    const { worker, expireEligibleReservations } = createSubject();

    worker.onApplicationBootstrap();
    expect(expireEligibleReservations).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(expireEligibleReservations).toHaveBeenCalledOnce();
    expect(expireEligibleReservations).toHaveBeenLastCalledWith(25, 4);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(expireEligibleReservations).toHaveBeenCalledTimes(2);
    worker.onApplicationShutdown();
  });

  it('prevents overlapping runs inside one process', async () => {
    let resolveRun: (value: InventoryExpiryRunSummary) => void = () =>
      undefined;
    const pendingRun = new Promise<InventoryExpiryRunSummary>((resolve) => {
      resolveRun = resolve;
    });
    const run = vi.fn().mockReturnValue(pendingRun);
    const { worker } = createSubject(true, run);

    const first = worker.handleScheduledRun();
    await expect(worker.handleScheduledRun()).resolves.toBeNull();
    expect(run).toHaveBeenCalledOnce();

    resolveRun(summary);
    await expect(first).resolves.toEqual(summary);
  });

  it('logs a completed summary and returns it', async () => {
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const { worker } = createSubject();

    await expect(worker.handleScheduledRun()).resolves.toEqual(summary);
    expect(log).toHaveBeenCalledWith({
      event: 'inventory_reservation_expiry_completed',
      ...summary,
    });
  });

  it('logs an error category without propagating or wedging later runs', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('sensitive database detail'))
      .mockResolvedValueOnce(summary);
    const { worker } = createSubject(true, run);

    await expect(worker.handleScheduledRun()).resolves.toBeNull();
    expect(error).toHaveBeenCalledWith({
      event: 'inventory_reservation_expiry_failed',
      batchSize: 25,
      errorCategory: 'Error',
    });
    await expect(worker.handleScheduledRun()).resolves.toEqual(summary);
  });
});
