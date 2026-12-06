import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { EnvironmentVariables } from '../config/environment.validation.js';
import { PrismaClient } from '../generated/prisma/client.js';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(config: ConfigService<EnvironmentVariables, true>) {
    const connectionString = config.getOrThrow<string>('DATABASE_URL');
    const adapter = new PrismaPg({
      connectionString,
      // Keep pooled sockets available through short pauses between catalogue reads.
      idleTimeoutMillis: 60_000,
    });

    super({
      adapter,
      // Neon may need longer than Prisma's default 2s to wake and open a connection.
      transactionOptions: { maxWait: 10_000, timeout: 15_000 },
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    try {
      // The pg adapter formats Date inputs in UTC and normalizes timestamptz
      // offsets as UTC. Other session zones can silently shift persisted times.
      const [session] = await this.$queryRaw<Array<{ timezone: string }>>`
        SELECT current_setting('TimeZone') AS timezone
      `;
      if (!['UTC', 'Etc/UTC', 'GMT', 'Etc/GMT'].includes(session?.timezone)) {
        throw new Error(
          'Database session timezone must be UTC. Configure the runtime database role or connection before startup.',
        );
      }
    } catch (error) {
      await this.$disconnect().catch(() => undefined);
      throw error;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
