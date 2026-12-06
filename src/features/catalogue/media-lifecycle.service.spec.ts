import { ConfigService } from '@nestjs/config';
import { MediaLifecycleService } from './media-lifecycle.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { CloudinaryImageStorage } from './cloudinary-image-storage.service.js';

function fixture() {
  const row = {
    id: 'media',
    productId: '11111111-1111-4111-8111-111111111111',
    storageProvider: 'cloudinary',
    mediaUrl: `/media/${'a'.repeat(32)}.png`,
    cloudinaryPublicId: `shubhamkriti/products/11111111-1111-4111-8111-111111111111/${'a'.repeat(32)}`,
    cloudinaryAssetId: 'asset',
    format: 'png',
    deliveryType: 'authenticated',
    processingStatus: 'READY',
  };
  let desiredPublic = true;
  let actualPublic = false;
  const update = vi.fn(async ({ data }) => {
    Object.assign(row, data);
    return row;
  });
  const tx = {
    $queryRaw: vi.fn(async () => []),
    product: {
      findFirst: vi.fn(async () =>
        desiredPublic ? { id: row.productId } : null,
      ),
    },
    productMedia: { findUnique: vi.fn(async () => row), update },
  };
  const prisma = {
    productMedia: {
      updateMany: vi.fn(async () => {
        row.processingStatus = 'PENDING';
        return { count: 1 };
      }),
      findMany: vi.fn(async () => [{ id: row.id }]),
    },
    $transaction: vi.fn(async (work) => work(tx)),
  };
  const cloud = {
    configured: true,
    setVisibility: vi.fn(async (_key, publicImage) => {
      actualPublic = publicImage;
      return {
        cloudinaryAssetId: 'asset',
        deliveryType: publicImage ? 'upload' : 'authenticated',
        processingStatus: 'READY',
        version: 2,
      };
    }),
  };
  const service = new MediaLifecycleService(
    prisma as unknown as PrismaService,
    cloud as unknown as CloudinaryImageStorage,
    new ConfigService({ NODE_ENV: 'test' }),
  );
  return {
    row,
    tx,
    prisma,
    cloud,
    service,
    setPublic(value: boolean) {
      desiredPublic = value;
    },
    actualPublic: () => actualPublic,
  };
}

describe('Durable media visibility lifecycle', () => {
  it('persists intent before publication and serializes publication with catalogue mutations', async () => {
    const f = fixture();
    await f.service.sync('media');
    expect(f.prisma.productMedia.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { processingStatus: 'PENDING' } }),
    );
    expect(f.tx.$queryRaw).toHaveBeenCalled();
    expect(f.cloud.setVisibility).toHaveBeenCalledWith(
      expect.stringContaining('cloudinary:'),
      true,
      'asset',
    );
    expect(f.row).toMatchObject({
      deliveryType: 'upload',
      processingStatus: 'READY',
    });
  });
  it('recovers after DB persistence fails following a successful provider change', async () => {
    const f = fixture();
    f.tx.productMedia.update.mockRejectedValueOnce(new Error('DB unavailable'));
    await f.service.sync('media');
    expect(f.actualPublic()).toBe(true);
    expect(f.row.processingStatus).toBe('PENDING');
    f.setPublic(false);
    await f.service.sync('media');
    expect(f.actualPublic()).toBe(false);
    expect(f.row).toMatchObject({
      deliveryType: 'authenticated',
      processingStatus: 'READY',
    });
  });
  it('retains retryable state on provider failure instead of claiming publication', async () => {
    const f = fixture();
    f.cloud.setVisibility.mockRejectedValueOnce(
      new Error('Cloudinary unavailable'),
    );
    await f.service.sync('media');
    expect(f.row.processingStatus).toBe('PENDING');
    expect(f.tx.productMedia.update).not.toHaveBeenCalled();
  });
  it('omits rows removed while queued and does not publish stale metadata', async () => {
    const f = fixture();
    f.prisma.productMedia.updateMany.mockResolvedValueOnce({ count: 0 });
    await f.service.sync('media');
    expect(f.cloud.setVisibility).not.toHaveBeenCalled();
  });
  it('refuses publication of a foreign namespace or a different product identity', async () => {
    for (const publicId of [
      `shubhamkriti/staging/products/${'a'.repeat(32)}`,
      `shubhamkriti/products/22222222-2222-4222-8222-222222222222/${'a'.repeat(32)}`,
    ]) {
      const f = fixture();
      f.row.cloudinaryPublicId = publicId;
      await f.service.sync('media');
      expect(f.cloud.setVisibility).not.toHaveBeenCalled();
      expect(f.row.processingStatus).toBe('PENDING');
    }
  });
  it('scheduled retries select pending and visibility-mismatched records in bounded batches', async () => {
    const f = fixture();
    await f.service.run();
    expect(f.prisma.productMedia.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 100,
        where: expect.objectContaining({
          storageProvider: 'cloudinary',
          OR: expect.any(Array),
        }),
      }),
    );
    expect(f.cloud.setVisibility).toHaveBeenCalledTimes(1);
  });
  it('retains a row without an asset identity for review without publishing it', async () => {
    const f = fixture();
    f.row.cloudinaryAssetId = '';
    await f.service.run();
    expect(f.cloud.setVisibility).not.toHaveBeenCalled();
    expect(f.row.processingStatus).toBe('PENDING');
  });
  it('retries publication after a provider timeout and after a worker restart', async () => {
    const f = fixture();
    f.cloud.setVisibility.mockRejectedValueOnce(new Error('provider timeout'));
    await f.service.run();
    expect(f.row.processingStatus).toBe('PENDING');
    const restarted = new MediaLifecycleService(
      f.prisma as unknown as PrismaService,
      f.cloud as unknown as CloudinaryImageStorage,
      new ConfigService({ NODE_ENV: 'test' }),
    );
    await restarted.run();
    expect(f.cloud.setVisibility).toHaveBeenCalledTimes(2);
    expect(f.row.processingStatus).toBe('READY');
  });
  it('allows publication to finish after the old 10s proxy deadline without losing durable intent', async () => {
    const f = fixture();
    const publish = f.cloud.setVisibility.getMockImplementation()!;
    f.cloud.setVisibility.mockImplementationOnce(async (...args) => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 11_000);
      expect(f.row.processingStatus).toBe('PENDING');
      return publish(...args);
    });
    try {
      await f.service.run();
    } finally {
      vi.restoreAllMocks();
    }
    expect(f.row.processingStatus).toBe('READY');
  });
});
