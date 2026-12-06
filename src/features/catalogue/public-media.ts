import type { ProductMedia } from '../../generated/prisma/client.js';
import { ImageStorage, IMAGE_KEY } from './image-storage.service.js';
import type { CloudinaryImageStorage } from './cloudinary-image-storage.service.js';

// One public visibility projection for catalogue and live cart media.
export async function publicMedia(
  images: Array<
    Pick<
      ProductMedia,
      | 'id'
      | 'productId'
      | 'mediaType'
      | 'mediaUrl'
      | 'altText'
      | 'displayOrder'
      | 'isPrimary'
      | 'storageProvider'
      | 'cloudinaryPublicId'
      | 'cloudinaryAssetId'
      | 'version'
      | 'deliveryType'
      | 'width'
      | 'height'
      | 'format'
      | 'byteSize'
      | 'processingStatus'
    >
  >,
  productId: string,
  storage?: ImageStorage,
  cloud?: CloudinaryImageStorage,
) {
  const media = [];
  for (const image of images) {
    if (image.mediaType !== 'IMAGE' || image.processingStatus !== 'READY')
      continue;
    if (image.storageProvider === 'cloudinary') {
      if (
        image.processingStatus !== 'READY' ||
        image.deliveryType !== 'upload' ||
        !image.cloudinaryPublicId?.startsWith(
          `shubhamkriti/products/${productId}/`,
        ) ||
        !image.cloudinaryAssetId ||
        !image.width ||
        !image.height ||
        !image.format ||
        !image.byteSize ||
        !cloud?.configured
      )
        continue;
      try {
        const mediaUrl = cloud.deliveryUrl({
          ...image,
          storageProvider: 'cloudinary',
          cloudinaryPublicId: image.cloudinaryPublicId,
          cloudinaryAssetId: image.cloudinaryAssetId,
          version: image.version!,
          deliveryType: 'upload',
          width: image.width,
          height: image.height,
          format: image.format,
          byteSize: image.byteSize,
          processingStatus: 'READY',
        });
        media.push({
          id: image.id,
          mediaUrl,
          altText: image.altText,
          displayOrder: image.displayOrder,
          isPrimary: image.isPrimary,
          width: image.width,
          height: image.height,
        });
      } catch {
        /* Corrupt or untrusted asset identities are never projected. */
      }
      continue;
    }
    const key = image.mediaUrl.slice('/media/'.length);
    if (
      image.storageProvider === 'local' &&
      image.mediaUrl.startsWith('/media/') &&
      IMAGE_KEY.test(key) &&
      (await storage?.exists(key))
    )
      media.push({
        id: image.id,
        mediaUrl: image.mediaUrl,
        altText: image.altText,
        displayOrder: image.displayOrder,
        isPrimary: image.isPrimary,
      });
  }

  return media;
}
