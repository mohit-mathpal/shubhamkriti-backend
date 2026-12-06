import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
  HttpException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { CatalogueService } from './catalogue.service.js';
import {
  ImageStorage,
  IMAGE_KEY,
  type StoredImage,
} from './image-storage.service.js';
import { AuditService } from '../auth/audit.service.js';
import type { MediaDto } from './catalogue.dto.js';
import {
  cloudinaryKey,
  mediaStorageKey,
} from './cloudinary-image-storage.service.js';
import {
  checkMediaDeadline,
  mediaRead,
  withMediaDeadline,
} from './media-deadline.js';

const LOCAL_DERIVATIVE_MAX_BYTES = 16 * 1024 * 1024;
const LOCAL_DERIVATIVE_MAX_ENTRIES = 128;
type LocalDerivative = { buffer: Buffer; mime: string };

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export interface UploadedImage {
  buffer: Buffer;
  mimetype: string;
  size: number;
}

export async function validatedImage(file?: UploadedImage) {
  if (!file?.buffer?.length)
    throw new BadRequestException('An image file is required');
  if (file.buffer.length > MAX_IMAGE_BYTES)
    throw new PayloadTooLargeException('Image must not exceed 5 MiB');
  const supported: Record<string, 'jpeg' | 'png' | 'webp'> = {
    'image/jpeg': 'jpeg',
    'image/png': 'png',
    'image/webp': 'webp',
  };
  const format = supported[file.mimetype];
  if (!format) throw new UnsupportedMediaTypeException('Use JPEG, PNG or WebP');
  try {
    const image = sharp(file.buffer, {
      failOn: 'warning',
      limitInputPixels: 25_000_000,
      animated: true,
    });
    const metadata = await image.metadata();
    if (
      metadata.format !== format ||
      (metadata.pages ?? 1) !== 1 ||
      !metadata.width ||
      !metadata.height
    ) {
      throw new Error('Content does not match declared type');
    }
    // Decode and re-encode: rejects truncated payloads and strips executable trailing data/metadata.
    const { data: buffer, info } = await image
      .rotate()
      .toFormat(format)
      .toBuffer({ resolveWithObject: true });
    if (buffer.length > MAX_IMAGE_BYTES)
      throw new PayloadTooLargeException('Processed image exceeds 5 MiB');
    return {
      buffer,
      extension: format === 'jpeg' ? 'jpg' : format,
      width: info.width,
      height: info.height,
      format,
      byteSize: buffer.length,
    };
  } catch (error) {
    if (error instanceof PayloadTooLargeException) throw error;
    throw new UnsupportedMediaTypeException(
      'Invalid or unsupported image content',
    );
  }
}

@Injectable()
export class CatalogueMediaService {
  private readonly localDerivatives = new Map<string, LocalDerivative>();
  private localDerivativeBytes = 0;
  private readonly logger = new Logger(CatalogueMediaService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogue: CatalogueService,
    private readonly storage: ImageStorage,
    private readonly audit: AuditService,
  ) {}

  async upload(
    productId: string,
    input: Omit<MediaDto, 'mediaUrl'>,
    file: UploadedImage | undefined,
    actor: AuthenticatedPrincipal,
  ) {
    const product = await mediaRead(() =>
      this.prisma.product.findUnique({
        where: { id: productId },
        select: { id: true, status: true },
      }),
    );
    if (!product) throw new NotFoundException('Product not found');
    if (product.status === 'ARCHIVED')
      throw new BadRequestException('Archived products cannot receive images');
    // PostgreSQL returns the canonical UUID, including for upper-case route input.
    productId = product.id;
    const image = await validatedImage(file);
    checkMediaDeadline();
    const key = `${randomBytes(16).toString('hex')}.${image.extension}`;
    const cleanupKey =
      this.storage.provider === 'cloudinary'
        ? cloudinaryKey(
            `shubhamkriti/products/${productId}/${key.split('.')[0]}`,
            image.extension,
          )
        : key;
    let stored: StoredImage | void;
    let uploaded = false;
    let persistenceStarted = false;
    let result: Awaited<ReturnType<CatalogueService['saveMedia']>>;
    try {
      stored = await this.storage.put(key, image.buffer, productId);
      uploaded = true;
      checkMediaDeadline();
      persistenceStarted = true;
      result = await this.catalogue.saveMedia(
        productId,
        undefined,
        { ...input, mediaUrl: `/media/${key}` },
        actor,
        stored
          ? {
              ...stored,
              processingStatus:
                stored.storageProvider === 'cloudinary' ? 'PENDING' : 'READY',
            }
          : {
              storageProvider: 'local',
              width: image.width,
              height: image.height,
              format: image.format,
              byteSize: image.byteSize,
              processingStatus: 'READY',
            },
      );
    } catch (error) {
      // A rejected exclusive local write must never remove a pre-existing file.
      if (!uploaded && this.storage.provider === 'local') throw error;
      // A rejected commit acknowledgement can race an in-flight COMMIT. Absence
      // in an immediate read alone cannot prove rollback. Catalogue 4xx errors
      // represent validation/constraint rejection; unknown DB outcomes defer cleanup.
      const confirmedRejection =
        error instanceof HttpException &&
        error.getStatus() >= 400 &&
        error.getStatus() < 500;
      try {
        const committed = await withMediaDeadline(
          10_000,
          async () => {
            const media = await mediaRead(() =>
              this.prisma.productMedia.findFirst({
                where: { mediaUrl: `/media/${key}` },
              }),
            );
            if (!media) {
              if (!persistenceStarted || confirmedRejection)
                await this.storage.remove(cleanupKey);
              else
                this.logger.error(
                  'Uncertain database commit: image retained for reconciliation',
                  { provider: this.storage.provider, key: cleanupKey },
                );
            }
            return media;
          },
          undefined,
          0,
        );
        if (committed && uploaded) return committed;
      } catch {
        this.logger.error('Unreferenced image cleanup deferred', {
          provider: this.storage.provider,
          key: cleanupKey,
        });
      }
      throw error;
    }
    // Metadata is committed. Never remove its bytes or report a failed upload if publication fails.
    // The periodic worker owns publication. PENDING was persisted in the same
    // transaction as the image metadata, so a process restart cannot lose work.
    return result;
  }

  register(
    _productId: string,
    _input: MediaDto,
    _actor: AuthenticatedPrincipal,
  ) {
    // Keeping the legacy route with a clear error prevents untrusted path registration
    // and cross-product references. Metadata edits continue through PATCH.
    throw new BadRequestException(
      'Use multipart image upload to create product media',
    );
  }

  async remove(productId: string, id: string, actor: AuthenticatedPrincipal) {
    const media = await mediaRead(() =>
      this.prisma.productMedia.findFirst({
        where: { id, productId },
      }),
    );
    if (!media) throw new NotFoundException('Media not found for product');
    checkMediaDeadline();
    const result = await this.catalogue.removeMedia(productId, id, actor);
    try {
      const key = mediaStorageKey(media);
      if (media.storageProvider === 'cloudinary' || IMAGE_KEY.test(key))
        await this.storage.remove(key, media.cloudinaryAssetId ?? undefined);
    } catch {
      this.logger.error('Unreferenced image cleanup deferred');
    }
    return result;
  }

  // Physical cleanup follows metadata commit. Failed public asset deletes remain retryable orphans;
  // previously delivered public copies can remain cached while CDN invalidation propagates.
  async reconcileOrphans(actor: AuthenticatedPrincipal) {
    const keys = await this.storage.keysBefore(
      new Date(Date.now() - 24 * 60 * 60 * 1000),
    );
    let removed = 0;
    // Record intent before the irreversible filesystem operation, including failures.
    await this.audit.record({
      eventType: 'catalogue.media.storage_reconciliation_requested',
      actorSubjectType: 'ADMIN',
      actorAdminUserId: actor.subjectId,
      sessionId: actor.sessionId,
      targetType: 'MEDIA_STORAGE',
      metadata: { candidateCount: keys.length },
    });
    for (const key of keys) {
      checkMediaDeadline();
      if (
        !(await mediaRead(() =>
          this.prisma.productMedia.findFirst({
            where: key.startsWith('cloudinary:')
              ? {
                  storageProvider: 'cloudinary',
                  cloudinaryPublicId: key
                    .slice('cloudinary:'.length)
                    .replace(/\.[^.]+$/, ''),
                }
              : { mediaUrl: `/media/${key}` },
            select: { id: true },
          }),
        ))
      ) {
        checkMediaDeadline();
        await this.storage.remove(key);
        removed++;
      }
    }
    await this.audit.record({
      eventType: 'catalogue.media.storage_reconciled',
      actorSubjectType: 'ADMIN',
      actorAdminUserId: actor.subjectId,
      sessionId: actor.sessionId,
      targetType: 'MEDIA_STORAGE',
      metadata: { removed },
    });
    return { removed };
  }

  async read(
    filename: string,
    staff?: AuthenticatedPrincipal,
    derivative?: { width: number; webp: boolean },
  ) {
    if (!IMAGE_KEY.test(filename))
      throw new NotFoundException('Image not found');
    const permittedStaff =
      staff?.subjectType === 'ADMIN' && staff.permissions.has('catalogue.read');
    const media = await mediaRead(() =>
      this.prisma.productMedia.findFirst({
        where: {
          mediaUrl: `/media/${filename}`,
          ...(!permittedStaff
            ? {
                product: {
                  status: 'ACTIVE',
                  category: { status: 'ACTIVE' },
                  variants: { some: { isActive: true, isDefault: true } },
                },
              }
            : {}),
        },
        select: {
          id: true,
          mediaUrl: true,
          storageProvider: true,
          cloudinaryPublicId: true,
          format: true,
          processingStatus: true,
          deliveryType: true,
        },
      }),
    );
    if (!media) throw new NotFoundException('Image not found');
    if (
      !permittedStaff &&
      (media.processingStatus !== 'READY' ||
        (media.storageProvider === 'cloudinary' &&
          media.deliveryType !== 'upload'))
    )
      throw new NotFoundException('Image not found');
    const sourceKey = mediaStorageKey(media);
    const derivativeKey =
      derivative && media.storageProvider === 'local'
        ? `${sourceKey}:${derivative.width}:${derivative.webp}`
        : undefined;
    if (
      derivativeKey &&
      this.localDerivatives.has(derivativeKey) &&
      (await this.storage.exists(sourceKey))
    ) {
      // File I/O can overlap a cache insertion or eviction from another request.
      const cached = this.localDerivatives.get(derivativeKey);
      if (cached) {
        this.localDerivatives.delete(derivativeKey);
        this.localDerivatives.set(derivativeKey, cached);
        return cached;
      }
    }
    const buffer = await this.storage.get(sourceKey);
    if (!buffer) throw new NotFoundException('Image not found');
    const format = media.format ?? filename.split('.').at(-1);
    const mime =
      format === 'jpg' || format === 'jpeg'
        ? 'image/jpeg'
        : format === 'png'
          ? 'image/png'
          : 'image/webp';
    if (!derivative || !derivativeKey) return { buffer, mime };

    // The visibility check above applies on every derivative request as well.
    const resized = sharp(buffer, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: derivative.width, withoutEnlargement: true });
    const webp = derivative.webp || mime === 'image/webp';
    if (webp) resized.webp({ quality: 75 });
    else if (mime === 'image/jpeg')
      resized.jpeg({ quality: 75, mozjpeg: true });
    const result = {
      buffer: await resized.toBuffer(),
      mime: webp ? 'image/webp' : mime,
    };
    this.rememberDerivative(derivativeKey, result);
    return result;
  }

  private rememberDerivative(key: string, image: LocalDerivative) {
    if (image.buffer.length > LOCAL_DERIVATIVE_MAX_BYTES) return;
    const prior = this.localDerivatives.get(key);
    if (prior) {
      this.localDerivativeBytes -= prior.buffer.length;
      this.localDerivatives.delete(key);
    }
    while (
      this.localDerivatives.size >= LOCAL_DERIVATIVE_MAX_ENTRIES ||
      this.localDerivativeBytes + image.buffer.length >
        LOCAL_DERIVATIVE_MAX_BYTES
    ) {
      const entry = this.localDerivatives.entries().next().value!;
      this.localDerivatives.delete(entry[0]);
      this.localDerivativeBytes -= entry[1].buffer.length;
    }
    this.localDerivatives.set(key, image);
    this.localDerivativeBytes += image.buffer.length;
  }
}
