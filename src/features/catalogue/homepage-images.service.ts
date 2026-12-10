import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import {
  validatedImage,
  type UploadedImage,
} from './catalogue-media.service.js';
import { CloudinaryImageStorage } from './cloudinary-image-storage.service.js';

const slots = [
  ['hero-everyday', 'Banner carousel', 'Everyday 22KT'],
  ['hero-gold', 'Banner carousel', 'The Gold Edit'],
  ['hero-arrivals', 'Banner carousel', 'New Arrivals'],
  ['category-earring', 'Shop by category', 'Earrings'],
  ['category-necklace', 'Shop by category', 'Necklaces'],
  ['category-bangle', 'Shop by category', 'Bangles'],
  ['category-ring', 'Shop by category', 'Rings'],
  ['category-chain', 'Shop by category', 'Chains'],
  ['category-mangalsutra', 'Shop by category', 'Mangalsutra'],
  ['category-heritage', 'Shop by category', 'Heritage Jewellery'],
  ['category-pendant', 'Shop by category', 'Pendants'],
  ['category-diamond', 'Shop by category', 'Diamond Jewellery'],
  ['feature-traditions', 'Homepage sections', 'Timeless Traditions'],
  ['feature-diamond', 'Homepage sections', 'Discover Diamond Jewellery'],
  ['feature-gold', 'Homepage sections', 'Discover Gold'],
  ['feature-birthstones', 'Homepage sections', 'Discover Birthstones'],
  ['feature-plain', 'Homepage sections', 'Plain Gold Designs'],
  ['feature-everyday', 'Homepage sections', 'Everyday 22KT collection'],
  ['feature-craft', 'Homepage sections', 'Crafted with Precision & Purpose'],
  ['feature-coins', 'Homepage sections', 'Gold Coins & Bars'],
  ['feature-assistance', 'Homepage sections', 'Personal Jewellery Assistance'],
  [
    'feature-assistance-detail',
    'Homepage sections',
    'Jewellery Assistance detail',
  ],
] as const;

const slotIds = new Set<string>(slots.map(([slot]) => slot));
const abandonedUploadDelay = 60 * 60 * 1000;

interface ImageFields {
  publicId: string | null;
  mediaUrl: string | null;
  altText: string | null;
}

const removedImage: ImageFields = {
  publicId: null,
  mediaUrl: null,
  altText: null,
};

@Injectable()
export class HomepageImagesService {
  private readonly logger = new Logger(HomepageImagesService.name);
  private cleaning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinary: CloudinaryImageStorage,
    private readonly audit: AuditService,
  ) {}

  listPublished() {
    return this.prisma.homepageImage.findMany({
      where: { slot: { in: [...slotIds] } },
      select: { slot: true, mediaUrl: true, altText: true },
    });
  }

  async listForAdmin() {
    const images = new Map(
      (await this.listPublished()).map((image) => [image.slot, image]),
    );
    return slots.map(([slot, section, label]) => {
      const image = images.get(slot);
      return {
        slot,
        section,
        label,
        state: image ? (image.mediaUrl ? 'uploaded' : 'removed') : 'default',
        mediaUrl: image?.mediaUrl ?? null,
        altText: image?.altText ?? null,
      };
    });
  }

  async upload(
    slot: string,
    altText: string,
    file: UploadedImage | undefined,
    actor: AuthenticatedPrincipal,
  ) {
    this.requireSlot(slot);
    if (!this.cloudinary.configured)
      throw new ServiceUnavailableException(
        'Cloudinary storage is not configured',
      );
    const image = await validatedImage(file);
    const publicId = `shubhamkriti/homepage/${randomBytes(16).toString('hex')}`;
    const uploadExpiresAt = new Date(Date.now() + abandonedUploadDelay);
    // Register the attempt before uploading so even an unknown provider outcome can be cleaned up.
    await this.prisma.homepageImageCleanup.create({
      data: { publicId, deleteAfter: uploadExpiresAt },
    });
    const mediaUrl = await this.cloudinary.putHomepage(publicId, image.buffer);
    return this.save(
      slot,
      { publicId, mediaUrl, altText },
      actor,
      uploadExpiresAt,
    );
  }

  remove(slot: string, actor: AuthenticatedPrincipal) {
    this.requireSlot(slot);
    return this.save(slot, removedImage, actor);
  }

  private requireSlot(slot: string) {
    if (!slotIds.has(slot))
      throw new NotFoundException('Homepage image slot not found');
  }

  private save(
    slot: string,
    image: ImageFields,
    actor: AuthenticatedPrincipal,
    uploadExpiresAt?: Date,
  ) {
    const { publicId, mediaUrl, altText } = image;
    return this.prisma.$transaction(async (tx) => {
      // Serialize changes to capture the actual previous asset, including first uploads.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(41002)::text`;
      if (publicId && uploadExpiresAt) {
        const { count } = await tx.homepageImageCleanup.deleteMany({
          where: {
            publicId,
            deleteAfter: { equals: uploadExpiresAt, gt: new Date() },
          },
        });
        if (!count)
          throw new ServiceUnavailableException(
            'Upload expired. Select the image and try again.',
          );
      }
      const previous = await tx.homepageImage.findUnique({ where: { slot } });
      await tx.homepageImage.upsert({
        where: { slot },
        create: { slot, ...image },
        update: image,
      });
      if (previous?.publicId) {
        await tx.homepageImageCleanup.create({
          data: { publicId: previous.publicId, deleteAfter: new Date() },
        });
      }
      await this.audit.recordWith(tx, {
        eventType: publicId
          ? 'homepage.image.uploaded'
          : 'homepage.image.removed',
        actorSubjectType: 'ADMIN',
        actorAdminUserId: actor.subjectId,
        sessionId: actor.sessionId,
        targetType: 'HomepageImage',
        targetId: slot,
      });
      return { slot, mediaUrl, altText };
    });
  }

  @Interval(60_000)
  async cleanUnusedImages() {
    if (this.cleaning || !this.cloudinary.configured) return;
    this.cleaning = true;
    try {
      const jobs = await this.prisma.homepageImageCleanup.findMany({
        where: { deleteAfter: { lte: new Date() } },
        orderBy: { deleteAfter: 'asc' },
        take: 10,
      });
      for (const { publicId, deleteAfter } of jobs) {
        // Claim before calling Cloudinary. An expired upload can no longer become active.
        const retryAt = new Date(Date.now() + 5 * 60_000);
        const claimed = await this.prisma.homepageImageCleanup.updateMany({
          where: { publicId, deleteAfter },
          data: { deleteAfter: retryAt },
        });
        if (!claimed.count) continue;
        try {
          await this.cloudinary.removeHomepage(publicId);
          await this.prisma.homepageImageCleanup.deleteMany({
            where: { publicId, deleteAfter: retryAt },
          });
        } catch {
          this.logger.warn('Homepage image cleanup will retry');
        }
      }
    } catch {
      this.logger.warn('Could not process homepage image cleanup');
    } finally {
      this.cleaning = false;
    }
  }
}
