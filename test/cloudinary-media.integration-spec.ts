import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import sharp from 'sharp';
import { MediaLifecycleService } from '../src/features/catalogue/media-lifecycle.service.js';
import {
  ImageStorage,
  type StoredImage,
} from '../src/features/catalogue/image-storage.service.js';
import {
  CloudinaryImageStorage,
  cloudinaryKey,
} from '../src/features/catalogue/cloudinary-image-storage.service.js';
import {
  catalogueAuthorizationFixture,
  type CatalogueAuthorizationFixture,
} from './helpers/catalogue-authorization.js';

class TestCloudStorage extends ImageStorage {
  override readonly provider = 'cloudinary' as const;
  readonly images = new Map<string, Buffer>();
  readonly assets = new Map<string, StoredImage>();
  readonly deleted: string[] = [];
  async put(key: string, data: Buffer, productId: string) {
    const metadata = await sharp(data).metadata();
    const publicId = `shubhamkriti/products/${productId}/${key.split('.')[0]}`;
    const reference = cloudinaryKey(publicId, 'png');
    this.images.set(reference, data);
    const stored: StoredImage = {
      storageProvider: 'cloudinary',
      cloudinaryPublicId: publicId,
      cloudinaryAssetId: key.split('.')[0],
      version: 1795900000,
      width: metadata.width!,
      height: metadata.height!,
      format: 'png',
      byteSize: data.length,
      deliveryType: 'authenticated',
      processingStatus: 'READY',
    };
    this.assets.set(reference, stored);
    return stored;
  }
  async get(key: string) {
    return this.images.get(key) ?? null;
  }
  async exists(key: string) {
    return this.images.has(key);
  }
  async remove(key: string) {
    this.deleted.push(key);
    this.images.delete(key);
    this.assets.delete(key);
  }
  async keysBefore(_date: Date) {
    return [...this.images.keys()];
  }
}

describe('Cloudinary vertical slice with PostgreSQL and isolated provider transport', () => {
  let f: CatalogueAuthorizationFixture;
  const storage = new TestCloudStorage();
  const cloud = new CloudinaryImageStorage(
    new ConfigService({
      CLOUDINARY_CLOUD_NAME: 'integration-test',
      CLOUDINARY_API_KEY: 'test',
      CLOUDINARY_API_SECRET: 'test',
    }),
  );
  const root = '/api/v1/admin/catalogue/products';
  const auth = () => `Bearer ${f.users['ADMIN']!.token}`;
  beforeAll(async () => {
    vi.spyOn(cloud, 'setVisibility').mockImplementation(
      async (key, visible, expected) => {
        const asset = storage.assets.get(key)!;
        expect(asset.cloudinaryAssetId).toBe(expected);
        asset.deliveryType = visible ? 'upload' : 'authenticated';
        return { ...asset };
      },
    );
    f = await catalogueAuthorizationFixture({
      imageStorage: storage,
      cloudinary: cloud,
    });
  }, 120_000);
  afterAll(async () => {
    await f?.close();
  });
  const upload = async (productId: string, order = 0, token = auth()) =>
    request(f.app.getHttpServer())
      .post(`${root}/${productId}/media/upload`)
      .set('Authorization', token)
      .field('altText', 'Validated gold ring')
      .field('displayOrder', String(order))
      .field('isPrimary', 'true')
      .attach(
        'file',
        await sharp({
          create: { width: 30, height: 20, channels: 3, background: '#c5a85c' },
        })
          .png()
          .toBuffer(),
        { filename: 'ring.png', contentType: 'image/png' },
      );

  it('persists identity, keeps draft previews private, publishes responsive-ready URLs and withdraws archived images', async () => {
    const product = await f.catalogue.createProduct(
      f.input(),
      f.users['ADMIN']!.principal,
    );
    const uploaded = await upload(product.id);
    expect(uploaded.status).toBe(201);
    const row = await f.prisma.productMedia.findUniqueOrThrow({
      where: { id: uploaded.body.id },
    });
    expect(row).toMatchObject({
      storageProvider: 'cloudinary',
      deliveryType: 'authenticated',
      width: 30,
      height: 20,
      format: 'png',
      processingStatus: 'PENDING',
    });
    expect(row.cloudinaryPublicId).toContain(
      `shubhamkriti/products/${product.id}/`,
    );
    await request(f.app.getHttpServer())
      .get(`/api/v1${row.mediaUrl}`)
      .expect(404);
    const preview = await request(f.app.getHttpServer())
      .get(`/api/v1${row.mediaUrl}`)
      .set('Authorization', auth())
      .expect(200);
    expect((await sharp(preview.body as Buffer).metadata()).width).toBe(30);
    await request(f.app.getHttpServer())
      .patch(`${root}/${product.id}`)
      .set('Authorization', auth())
      .send({ status: 'ACTIVE' })
      .expect(200);
    const pending = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${product.slug}`)
      .expect(200);
    expect(pending.body.media).toEqual([]);
    await f.app.get(MediaLifecycleService).run();
    const published = await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${product.slug}`)
      .expect(200);
    expect(published.body.media[0].mediaUrl).toBe(
      `https://res.cloudinary.com/integration-test/image/upload/v1795900000/${row.cloudinaryPublicId}.png`,
    );
    expect(published.body.media[0]).not.toHaveProperty('cloudinaryAssetId');
    expect(published.body.media[0]).not.toHaveProperty('deliveryType');
    await request(f.app.getHttpServer())
      .patch(`${root}/${product.id}`)
      .set('Authorization', auth())
      .send({ status: 'DRAFT' })
      .expect(200);
    await f.app.get(MediaLifecycleService).run();
    expect(
      (await f.prisma.productMedia.findUniqueOrThrow({ where: { id: row.id } }))
        .deliveryType,
    ).toBe('authenticated');
    await request(f.app.getHttpServer())
      .get(`/api/v1${row.mediaUrl}`)
      .expect(404);
    await request(f.app.getHttpServer())
      .patch(`${root}/${product.id}`)
      .set('Authorization', auth())
      .send({ status: 'ACTIVE' })
      .expect(200);
    await f.app.get(MediaLifecycleService).run();
    await request(f.app.getHttpServer())
      .post(`${root}/${product.id}/archive`)
      .set('Authorization', auth())
      .expect(201);
    await f.app.get(MediaLifecycleService).run();
    expect(
      (await f.prisma.productMedia.findUniqueOrThrow({ where: { id: row.id } }))
        .deliveryType,
    ).toBe('authenticated');
    await request(f.app.getHttpServer())
      .get(`/api/v1/catalogue/products/${product.slug}`)
      .expect(404);
    expect(storage.images.size).toBe(1); // Archive retains the original.
    const denied = await upload(product.id, 1);
    expect(denied.status).toBe(400);
  });

  it('cleans a failed DB write, preserves ordering/primary switches and scopes deletion to its product', async () => {
    const actor = f.users['ADMIN']!.principal;
    const product = await f.catalogue.createProduct(f.input(), actor);
    const first = await upload(product.id);
    expect(first.status).toBe(201);
    const before = storage.images.size;
    const conflict = await upload(product.id); // Duplicate display order fails in PostgreSQL.
    expect(conflict.status).toBe(409);
    expect(storage.images.size).toBe(before);
    const second = await upload(product.id, 1);
    expect(second.status).toBe(201);
    const rows = await f.catalogue.listMedia(product.id);
    expect(rows.map((m) => [m.displayOrder, m.isPrimary])).toEqual([
      [0, false],
      [1, true],
    ]);
    const other = await f.catalogue.createProduct(f.input(), actor);
    await request(f.app.getHttpServer())
      .delete(`${root}/${other.id}/media/${first.body.id}`)
      .set('Authorization', auth())
      .expect(404);
    await request(f.app.getHttpServer())
      .delete(`${root}/${product.id}/media/${second.body.id}`)
      .set('Authorization', auth())
      .expect(200);
    expect((await f.catalogue.listMedia(product.id))[0]!.isPrimary).toBe(true);
    expect(
      storage.assets.has(cloudinaryKey(second.body.cloudinaryPublicId, 'png')),
    ).toBe(false);
  });
});
