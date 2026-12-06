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
  CartCleanupService,
  type CartCleanupSummary,
} from './cart-cleanup.service.js';

const INTERVAL_NAME = 'cart-cleanup-interval';
const STARTUP_NAME = 'cart-cleanup-startup';

@Injectable()
export class CartCleanupWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(CartCleanupWorker.name);
  private running = false;

  constructor(
    private readonly cleanup: CartCleanupService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.isEnabled()) {
      this.logger.log({ event: 'cart_cleanup_disabled' });
      return;
    }
    const intervalSeconds = this.config.getOrThrow<number>(
      'CART_CLEANUP_INTERVAL_SECONDS',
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
    this.logger.log({ event: 'cart_cleanup_scheduled', intervalSeconds });
  }

  onApplicationShutdown(): void {
    if (this.schedulerRegistry.doesExist('timeout', STARTUP_NAME)) {
      this.schedulerRegistry.deleteTimeout(STARTUP_NAME);
    }
    if (this.schedulerRegistry.doesExist('interval', INTERVAL_NAME)) {
      this.schedulerRegistry.deleteInterval(INTERVAL_NAME);
    }
  }

  async handleScheduledRun(): Promise<CartCleanupSummary | null> {
    if (!this.isEnabled()) return null;
    if (this.running) {
      this.logger.warn({ event: 'cart_cleanup_overlap_skipped' });
      return null;
    }
    const batchSize = this.config.getOrThrow<number>('CART_CLEANUP_BATCH_SIZE');
    const maxBatches = this.config.getOrThrow<number>(
      'CART_CLEANUP_MAX_BATCHES_PER_RUN',
    );
    this.running = true;
    this.logger.log({ event: 'cart_cleanup_started', batchSize, maxBatches });
    try {
      const summary = await this.cleanup.cleanupExpiredCarts(
        batchSize,
        maxBatches,
      );
      this.logger.log({ event: 'cart_cleanup_completed', ...summary });
      return summary;
    } catch (error: unknown) {
      this.logger.error({
        event: 'cart_cleanup_failed',
        batchSize,
        errorCategory:
          error instanceof Error ? error.constructor.name : 'UnknownError',
      });
      return null;
    } finally {
      this.running = false;
    }
  }

  private isEnabled(): boolean {
    return this.config.getOrThrow<boolean>('CART_CLEANUP_ENABLED');
  }
}
