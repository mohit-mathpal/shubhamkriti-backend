import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import {
  OrderExpiryRunSummary,
  OrderExpiryService,
} from './order-expiry.service.js';
import { OrderExpiryWorker } from './order-expiry.worker.js';

const summary: OrderExpiryRunSummary = {
  inspectedCount: 2,
  expiredCount: 2,
  releasedReservationCount: 3,
  skippedCount: 0,
  batchCount: 1,
  durationMs: 3,
  safetyLimitReached: false,
};

describe('OrderExpiryWorker', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function createSubject(
    enabled = true,
    expireEligibleOrders = vi.fn().mockResolvedValue(summary),
  ) {
    const values = {
      ORDER_EXPIRY_ENABLED: enabled,
      ORDER_EXPIRY_INTERVAL_SECONDS: 30,
      ORDER_EXPIRY_BATCH_SIZE: 20,
      ORDER_EXPIRY_MAX_BATCHES_PER_RUN: 4,
    };
    const config = {
      getOrThrow: vi.fn((key: keyof typeof values) => values[key]),
    } as unknown as ConfigService<EnvironmentVariables, true>;
    const schedulerRegistry = new SchedulerRegistry();
    const worker = new OrderExpiryWorker(
      { expireEligibleOrders } as unknown as OrderExpiryService,
      config,
      schedulerRegistry,
    );
    return { worker, schedulerRegistry, expireEligibleOrders };
  }

  it('runs asynchronously after startup and at the configured interval', async () => {
    const { worker, expireEligibleOrders } = createSubject();
    worker.onApplicationBootstrap();
    expect(expireEligibleOrders).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(expireEligibleOrders).toHaveBeenCalledWith(20, 4);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(expireEligibleOrders).toHaveBeenCalledTimes(2);
    await worker.onApplicationShutdown();
  });

  it('prevents overlap and resumes after the active run', async () => {
    let finish: (value: OrderExpiryRunSummary) => void = () => undefined;
    const pending = new Promise<OrderExpiryRunSummary>((resolve) => {
      finish = resolve;
    });
    const run = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(summary);
    const { worker } = createSubject(true, run);
    const first = worker.handleScheduledRun();
    await expect(worker.handleScheduledRun()).resolves.toBeNull();
    finish(summary);
    await expect(first).resolves.toEqual(summary);
    await Promise.resolve();
    await expect(worker.handleScheduledRun()).resolves.toEqual(summary);
  });

  it('clears timers, waits for an active run, and rejects later runs on shutdown', async () => {
    let finish: (value: OrderExpiryRunSummary) => void = () => undefined;
    const pending = new Promise<OrderExpiryRunSummary>((resolve) => {
      finish = resolve;
    });
    const { worker, schedulerRegistry } = createSubject(
      true,
      vi.fn().mockReturnValue(pending),
    );
    worker.onApplicationBootstrap();
    const active = worker.handleScheduledRun();
    let shutdownFinished = false;
    const shutdown = worker.onApplicationShutdown().then(() => {
      shutdownFinished = true;
    });
    await Promise.resolve();
    expect(shutdownFinished).toBe(false);
    expect(schedulerRegistry.getIntervals()).toEqual([]);
    expect(schedulerRegistry.getTimeouts()).toEqual([]);
    finish(summary);
    await active;
    await shutdown;
    await expect(worker.handleScheduledRun()).resolves.toBeNull();
  });

  it('logs only an error category and permits a later run', async () => {
    const error = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const run = vi
      .fn()
      .mockRejectedValueOnce(new Error('sensitive detail'))
      .mockResolvedValueOnce(summary);
    const { worker } = createSubject(true, run);
    await expect(worker.handleScheduledRun()).resolves.toBeNull();
    await Promise.resolve();
    expect(error).toHaveBeenCalledWith({
      event: 'order_expiry_failed',
      batchSize: 20,
      errorCategory: 'Error',
    });
    await expect(worker.handleScheduledRun()).resolves.toEqual(summary);
  });
});
