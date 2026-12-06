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
  InventoryExpiryRunSummary,
  InventoryExpiryService,
} from './inventory-expiry.service.js';

const INTERVAL_NAME = 'inventory-reservation-expiry-interval';
const STARTUP_NAME = 'inventory-reservation-expiry-startup';

@Injectable()
export class InventoryExpiryWorker
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(InventoryExpiryWorker.name);
  private running = false;

  constructor(
    private readonly expiryService: InventoryExpiryService,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly schedulerRegistry: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.isEnabled()) {
      this.logger.log({
        event: 'inventory_reservation_expiry_disabled',
      });
      return;
    }

    const intervalSeconds = this.config.getOrThrow<number>(
      'INVENTORY_RESERVATION_EXPIRY_INTERVAL_SECONDS',
    );
    const startup = setTimeout(() => {
      void this.handleScheduledRun();
    }, 0);
    startup.unref();
    this.schedulerRegistry.addTimeout(STARTUP_NAME, startup);

    const interval = setInterval(() => {
      void this.handleScheduledRun();
    }, intervalSeconds * 1_000);
    interval.unref();
    this.schedulerRegistry.addInterval(INTERVAL_NAME, interval);

    this.logger.log({
      event: 'inventory_reservation_expiry_scheduled',
      intervalSeconds,
    });
  }

  onApplicationShutdown(): void {
    if (this.schedulerRegistry.doesExist('timeout', STARTUP_NAME)) {
      this.schedulerRegistry.deleteTimeout(STARTUP_NAME);
    }
    if (this.schedulerRegistry.doesExist('interval', INTERVAL_NAME)) {
      this.schedulerRegistry.deleteInterval(INTERVAL_NAME);
    }
  }

  async handleScheduledRun(): Promise<InventoryExpiryRunSummary | null> {
    if (!this.isEnabled()) {
      return null;
    }
    if (this.running) {
      this.logger.warn({
        event: 'inventory_reservation_expiry_overlap_skipped',
      });
      return null;
    }

    const batchSize = this.config.getOrThrow<number>(
      'INVENTORY_RESERVATION_EXPIRY_BATCH_SIZE',
    );
    const maxBatches = this.config.getOrThrow<number>(
      'INVENTORY_RESERVATION_EXPIRY_MAX_BATCHES_PER_RUN',
    );
    this.running = true;
    this.logger.log({
      event: 'inventory_reservation_expiry_started',
      batchSize,
      maxBatches,
    });

    try {
      const summary = await this.expiryService.expireEligibleReservations(
        batchSize,
        maxBatches,
      );
      this.logger.log({
        event: 'inventory_reservation_expiry_completed',
        ...summary,
      });
      return summary;
    } catch (error: unknown) {
      this.logger.error({
        event: 'inventory_reservation_expiry_failed',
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
    return this.config.getOrThrow<boolean>(
      'INVENTORY_RESERVATION_EXPIRY_ENABLED',
    );
  }
}
