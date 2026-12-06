import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from '../config/environment.validation.js';

const prismaMocks = vi.hoisted(() => ({
  adapter: { adapterName: 'mock-postgresql-adapter' },
  adapterConfigurations: [] as unknown[],
  clientConfigurations: [] as unknown[],
  connect: vi.fn<() => Promise<void>>(),
  disconnect: vi.fn<() => Promise<void>>(),
  query: vi.fn<() => Promise<Array<{ timezone: string }>>>(),
}));

vi.mock('@prisma/adapter-pg', () => ({
  PrismaPg: vi.fn(function PrismaPgMock(configuration: unknown) {
    prismaMocks.adapterConfigurations.push(configuration);
    return prismaMocks.adapter;
  }),
}));

vi.mock('../generated/prisma/client.js', () => ({
  PrismaClient: class PrismaClientMock {
    constructor(configuration: unknown) {
      prismaMocks.clientConfigurations.push(configuration);
    }

    $connect = prismaMocks.connect;
    $disconnect = prismaMocks.disconnect;
    $queryRaw = prismaMocks.query;
  },
}));

import { PrismaService } from './prisma.service.js';

describe('PrismaService', () => {
  const databaseUrl =
    'postgresql://test_user:test_password@pooler.example.com/test_database?sslmode=require';

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMocks.adapterConfigurations.length = 0;
    prismaMocks.clientConfigurations.length = 0;
    prismaMocks.connect.mockResolvedValue(undefined);
    prismaMocks.disconnect.mockResolvedValue(undefined);
    prismaMocks.query.mockResolvedValue([{ timezone: 'UTC' }]);
  });

  function createService(getOrThrow = vi.fn().mockReturnValue(databaseUrl)) {
    const config = { getOrThrow } as unknown as ConfigService<
      EnvironmentVariables,
      true
    >;

    return { service: new PrismaService(config), getOrThrow };
  }

  it('initializes the Prisma client when its Nest module initializes', async () => {
    const { service } = createService();

    await service.onModuleInit();

    expect(prismaMocks.connect).toHaveBeenCalledOnce();
  });

  it('configures PrismaPg with the pooled runtime DATABASE_URL', () => {
    createService();

    expect(prismaMocks.adapterConfigurations).toEqual([
      { connectionString: databaseUrl, idleTimeoutMillis: 60_000 },
    ]);
    expect(prismaMocks.clientConfigurations).toEqual([
      {
        adapter: prismaMocks.adapter,
        transactionOptions: { maxWait: 10_000, timeout: 15_000 },
      },
    ]);
  });

  it.each(['Asia/Calcutta', 'America/New_York'])(
    'refuses a non-UTC database session (%s) before accepting traffic',
    async (timezone) => {
      prismaMocks.query.mockResolvedValue([{ timezone }]);
      const { service } = createService();
      await expect(service.onModuleInit()).rejects.toThrow(
        'timezone must be UTC',
      );
      expect(prismaMocks.disconnect).toHaveBeenCalledOnce();
    },
  );

  it('fails closed and disconnects when timezone verification is unavailable', async () => {
    prismaMocks.query.mockRejectedValueOnce(
      new Error('Database check unavailable'),
    );
    const { service } = createService();
    await expect(service.onModuleInit()).rejects.toThrow(
      'Database check unavailable',
    );
    expect(prismaMocks.disconnect).toHaveBeenCalledOnce();
  });

  it('disconnects the Prisma client during graceful shutdown', async () => {
    const { service } = createService();

    await service.onModuleDestroy();

    expect(prismaMocks.disconnect).toHaveBeenCalledOnce();
  });

  it('requests only DATABASE_URL from typed runtime configuration', () => {
    const { getOrThrow } = createService();

    expect(getOrThrow).toHaveBeenCalledOnce();
    expect(getOrThrow).toHaveBeenCalledWith('DATABASE_URL');
  });

  it('propagates a missing DATABASE_URL configuration error', () => {
    const configurationError = new Error('DATABASE_URL is missing');
    const getOrThrow = vi.fn(() => {
      throw configurationError;
    });

    expect(() => createService(getOrThrow)).toThrow(configurationError);
    expect(prismaMocks.adapterConfigurations).toHaveLength(0);
  });
});
