import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { EnvironmentVariables } from '../../config/environment.validation.js';
import {
  OrderExpiryRunSummary,
  OrderExpiryService,
} from './order-expiry.service.js';

const INTERVAL_NAME = 'order-expiry-interval';
const STARTUP_NAME = 'order-expiry-startup';

@Injectable()
export class OrderExpiryWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(OrderExpiryWorker.name);
  private currentRun: Promise<OrderExpiryRunSummary | null> | null = null;
  private shuttingDown = false;

  constructor(
    private readonly expiryService: OrderExpiryService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.isEnabled()) {
      this.logger.log({ event: 'order_expiry_disabled' });
      return;
    }
    const intervalSeconds = this.config.getOrThrow<number>(
      'ORDER_EXPIRY_INTERVAL_SECONDS',
    );
    const startup = setTimeout(() => void this.handleScheduledRun(), 0);
    startup.unref();
    this.schedulerRegistry.addTimeout(STARTUP_NAME, startup);
    const interval = setInterval(
      () => void this.handleScheduledRun(),
      intervalSeconds * 1_000,
    );
    interval.unref();
    this.schedulerRegistry.addInterval(INTERVAL_NAME, interval);
    this.logger.log({ event: 'order_expiry_scheduled', intervalSeconds });
  }

  async onApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.schedulerRegistry.doesExist('timeout', STARTUP_NAME)) {
      this.schedulerRegistry.deleteTimeout(STARTUP_NAME);
    }
    if (this.schedulerRegistry.doesExist('interval', INTERVAL_NAME)) {
      this.schedulerRegistry.deleteInterval(INTERVAL_NAME);
    }
    await this.currentRun;
  }

  handleScheduledRun(): Promise<OrderExpiryRunSummary | null> {
    if (!this.isEnabled() || this.shuttingDown) return Promise.resolve(null);
    if (this.currentRun) {
      this.logger.warn({ event: 'order_expiry_overlap_skipped' });
      return Promise.resolve(null);
    }

    const batchSize = this.config.getOrThrow<number>('ORDER_EXPIRY_BATCH_SIZE');
    const maxBatches = this.config.getOrThrow<number>(
      'ORDER_EXPIRY_MAX_BATCHES_PER_RUN',
    );
    this.logger.log({ event: 'order_expiry_started', batchSize, maxBatches });
    const run = this.run(batchSize, maxBatches);
    this.currentRun = run;
    void run.finally(() => {
      if (this.currentRun === run) this.currentRun = null;
    });
    return run;
  }

  private async run(
    batchSize: number,
    maxBatches: number,
  ): Promise<OrderExpiryRunSummary | null> {
    try {
      const summary = await this.expiryService.expireEligibleOrders(
        batchSize,
        maxBatches,
      );
      if (summary.skippedCount > 0) {
        this.logger.warn({
          event: 'order_expiry_order_failures',
          failedCount: summary.skippedCount,
        });
      }
      this.logger.log({ event: 'order_expiry_completed', ...summary });
      return summary;
    } catch (error: unknown) {
      this.logger.error({
        event: 'order_expiry_failed',
        batchSize,
        errorCategory:
          error instanceof Error ? error.constructor.name : 'UnknownError',
      });
      return null;
    }
  }

  private isEnabled(): boolean {
    return this.config.getOrThrow<boolean>('ORDER_EXPIRY_ENABLED');
  }
}
