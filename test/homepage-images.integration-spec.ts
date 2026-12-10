import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudinaryImageStorage } from '../src/features/catalogue/cloudinary-image-storage.service.js';
import { HomepageImagesService } from '../src/features/catalogue/homepage-images.service.js';
import { catalogueAuthorizationFixture } from './helpers/catalogue-authorization.js';

describe('Homepage photo management', () => {
  const adminPath = '/api/v1/admin/online-store/homepage/images';
  const publicPath = '/api/v1/storefront/homepage/images';
  const slot = 'hero-gold';
  const cloudinary = new CloudinaryImageStorage(
    new ConfigService({
      CLOUDINARY_CLOUD_NAME: 'test-cloud',
      CLOUDINARY_API_KEY: 'test',
      CLOUDINARY_API_SECRET: 'test',
    }),
  );
  const assets = new Set<string>();
  const uploadToCloud = vi
    .spyOn(cloudinary, 'putHomepage')
    .mockImplementation(async (publicId, bytes) => {
      expect((await sharp(bytes).metadata()).format).toBe('png');
      assets.add(publicId);
      return `https://res.cloudinary.com/test-cloud/image/upload/v123/${publicId}.png`;
    });
  vi.spyOn(cloudinary, 'removeHomepage').mockImplementation(
    async (publicId) => {
      assets.delete(publicId);
    },
  );

  let fixture: Awaited<ReturnType<typeof catalogueAuthorizationFixture>>;
  let photo: Buffer;
  const api = () => request(fixture.app.getHttpServer());
  const authorization = (role = 'ADMIN') =>
    `Bearer ${fixture.users[role]!.token}`;
  const upload = (location: string, altText: string, bytes = photo) =>
    api()
      .post(`${adminPath}/${location}`)
      .set('Authorization', authorization())
      .field('altText', altText)
      .attach('file', bytes, {
        filename: 'homepage.png',
        contentType: 'image/png',
      });

  beforeAll(async () => {
    fixture = await catalogueAuthorizationFixture({ cloudinary });
    photo = await sharp({
      create: { width: 64, height: 36, channels: 3, background: '#c5a85c' },
    })
      .png()
      .toBuffer();
  });
  afterAll(async () => {
    await fixture?.close();
  });

  it('requires staff with media permission and rejects unknown slots and invalid bytes', async () => {
    await api().get(adminPath).expect(401);
    await api()
      .delete(`${adminPath}/${slot}`)
      .set('Authorization', authorization('NONE'))
      .expect(403);
    const list = await api()
      .get(adminPath)
      .set('Authorization', authorization())
      .expect(200);
    expect(list.body).toContainEqual(
      expect.objectContaining({ slot, state: 'default' }),
    );
    await upload('unknown', '').expect(404);
    await upload(slot, '', Buffer.from('not an image')).expect(415);
    expect(uploadToCloud).not.toHaveBeenCalled();
    await api()
      .get(publicPath)
      .expect('Cache-Control', 'no-store')
      .expect(200, []);
  });

  it('immediately publishes changes and cleans up replaced or deleted assets', async () => {
    const first = await upload(slot, ' Gold necklace ').expect(201);
    expect(first.body).toEqual({
      slot,
      mediaUrl: expect.stringMatching(/\/homepage\//),
      altText: 'Gold necklace',
    });
    await api().get(publicPath).expect(200, [first.body]);
    const firstAsset = [...assets][0]!;

    const replacement = await upload(slot, '').expect(201);
    expect(replacement.body.mediaUrl).not.toBe(first.body.mediaUrl);
    await api().get(publicPath).expect(200, [replacement.body]);
    const service = fixture.app.get(HomepageImagesService);
    await service.cleanUnusedImages();
    expect(assets.has(firstAsset)).toBe(false);
    expect(assets.size).toBe(1);

    const removed = { slot, mediaUrl: null, altText: null };
    await api()
      .delete(`${adminPath}/${slot}`)
      .set('Authorization', authorization())
      .expect(200, removed);
    await api().get(publicPath).expect(200, [removed]);
    await service.cleanUnusedImages();
    expect(assets.size).toBe(0);
    expect(await fixture.prisma.homepageImageCleanup.count()).toBe(0);
    expect(await fixture.prisma.productMedia.count()).toBe(0);
  });
});
