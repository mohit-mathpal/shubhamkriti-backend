import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service.js';
import { withMediaDeadline } from './media-deadline.js';
import {
  CloudinaryImageStorage,
  mediaStorageKey,
} from './cloudinary-image-storage.service.js';

export const PUBLIC_IMAGE_PRODUCT = {
  status: 'ACTIVE' as const,
  category: { status: 'ACTIVE' as const },
  variants: { some: { isActive: true, isDefault: true } },
};

@Injectable()
export class MediaLifecycleService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MediaLifecycleService.name);
  private running = false;
  private cursor: string | undefined;
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloud: CloudinaryImageStorage,
    private readonly config: ConfigService,
  ) {}

  onApplicationBootstrap() {
    // No network calls or destructive work during dependency construction.
    if (this.config.get('NODE_ENV') !== 'test') void this.run();
  }
  @Interval(60_000)
  async scheduledRun() {
    if (this.config.get('NODE_ENV') !== 'test') await this.run();
  }
  async run() {
    if (!this.cloud.configured || this.running) return;
    this.running = true;
    try {
      const candidates = await this.prisma.productMedia.findMany({
        where: {
          storageProvider: 'cloudinary',
          OR: [
            { processingStatus: 'PENDING' },
            { deliveryType: 'authenticated', product: PUBLIC_IMAGE_PRODUCT },
            { deliveryType: 'upload', product: { NOT: PUBLIC_IMAGE_PRODUCT } },
          ],
          ...(this.cursor ? { id: { gt: this.cursor } } : {}),
        },
        orderBy: { id: 'asc' },
        take: 100,
        select: { id: true },
      });
      for (const { id } of candidates) await this.sync(id);
      this.cursor =
        candidates.length === 100 ? candidates.at(-1)!.id : undefined;
    } catch {
      this.logger.error(
        'Cloudinary media visibility reconciliation deferred; next run will retry',
      );
    } finally {
      this.running = false;
    }
  }

  async syncProduct(productId: string) {
    if (!this.cloud.configured) return;
    try {
      const media = await this.prisma.productMedia.findMany({
        where: { productId, storageProvider: 'cloudinary' },
        select: { id: true },
      });
      for (const { id } of media) await this.sync(id);
    } catch {
      this.logger.error('Product image visibility reconciliation deferred');
    }
  }

  async sync(id: string) {
    try {
      // Durable intent survives a crash or a DB failure after Cloudinary changes type.
      const pending = await this.prisma.productMedia.updateMany({
        where: { id, storageProvider: 'cloudinary' },
        data: { processingStatus: 'PENDING' },
      });
      if (!pending.count) return;
      await withMediaDeadline(
        55_000,
        () =>
          this.prisma.$transaction(
            async (tx) => {
              // Same lock as catalogue writes: status/default/category cannot change during publication.
              await tx.$queryRaw`SELECT pg_advisory_xact_lock(41001)::text`;
              const media = await tx.productMedia.findUnique({ where: { id } });
              if (!media || media.storageProvider !== 'cloudinary') return;
              if (!media.cloudinaryAssetId)
                throw new Error('Cloudinary asset identity is missing');
              if (
                !media.cloudinaryPublicId?.startsWith(
                  `shubhamkriti/products/${media.productId}/`,
                )
              )
                throw new Error(
                  'Cloudinary identity is outside the stored product',
                );
              const publicProduct = await tx.product.findFirst({
                where: { id: media.productId, ...PUBLIC_IMAGE_PRODUCT },
                select: { id: true },
              });
              const updated = await this.cloud.setVisibility(
                mediaStorageKey(media),
                !!publicProduct,
                media.cloudinaryAssetId!,
              );
              if (updated.cloudinaryAssetId !== media.cloudinaryAssetId)
                throw new Error(
                  'Cloudinary asset identity does not match stored media',
                );
              await tx.productMedia.update({ where: { id }, data: updated });
            },
            { timeout: 50_000, maxWait: 5_000 },
          ),
        undefined,
        5_000,
      );
    } catch {
      // PENDING is retryable and excluded from public projections; never report rollback of a committed upload.
      this.logger.error(
        'Cloudinary media visibility update pending; reconciliation will retry',
        { mediaId: id },
      );
    }
  }
}
