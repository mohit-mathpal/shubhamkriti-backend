import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
  ConflictException,
} from '@nestjs/common';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import sharp from 'sharp';
import {
  CatalogueMediaService,
  MAX_IMAGE_BYTES,
  validatedImage,
  type UploadedImage,
} from './catalogue-media.service.js';
import { LocalImageStorage } from './image-storage.service.js';
import { MemoryImages } from '../../../test/helpers/memory-images.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { CatalogueService } from './catalogue.service.js';
import type { AuditService } from '../auth/audit.service.js';
import type { AuthenticatedPrincipal } from '../auth/auth.types.js';
import { withMediaDeadline } from './media-deadline.js';

const actor: AuthenticatedPrincipal = {
  subjectType: 'ADMIN',
  subjectId: 'staff',
  sessionId: 'session',
  roleCodes: ['ADMIN'],
  permissions: new Set(['catalogue.read']),
};
const image = async (
  format: 'png' | 'jpeg' | 'webp' = 'png',
): Promise<UploadedImage> => {
  const buffer = await sharp({
    create: { width: 3, height: 2, channels: 3, background: '#bba260' },
  })
    .toFormat(format)
    .toBuffer();
  return { buffer, mimetype: `image/${format}`, size: buffer.length };
};

describe('Decoded image validation', () => {
  it.each(['png', 'jpeg', 'webp'] as const)(
    'decodes and re-encodes %s bytes',
    async (format) => {
      const result = await validatedImage(await image(format));
      expect((await sharp(result.buffer).metadata()).format).toBe(format);
      expect(result.extension).toBe(format === 'jpeg' ? 'jpg' : format);
    },
  );
  it('rejects a missing or empty upload', async () => {
    await expect(validatedImage()).rejects.toThrow('image file is required');
    await expect(
      validatedImage({
        buffer: Buffer.alloc(0),
        size: 0,
        mimetype: 'image/png',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
  it('rejects oversized bytes independently of claimed size', async () => {
    await expect(
      validatedImage({
        buffer: Buffer.alloc(MAX_IMAGE_BYTES + 1),
        size: 1,
        mimetype: 'image/png',
      }),
    ).rejects.toThrow('5 MiB');
  });
  it('rejects declared MIME/content mismatch and executable content', async () => {
    await expect(
      validatedImage({ ...(await image('png')), mimetype: 'image/jpeg' }),
    ).rejects.toThrow('image content');
    await expect(
      validatedImage({
        buffer: Buffer.from('<script>alert(1)</script>'),
        size: 25,
        mimetype: 'image/png',
      }),
    ).rejects.toThrow('image content');
    await expect(
      validatedImage({ ...(await image('png')), mimetype: 'image/svg+xml' }),
    ).rejects.toThrow('JPEG, PNG or WebP');
  });
  it('rejects a file with a valid header but truncated image payload', async () => {
    const valid = await image();
    await expect(
      validatedImage({ ...valid, buffer: valid.buffer.subarray(0, 40) }),
    ).rejects.toThrow('image content');
  });
  it('applies orientation and strips EXIF before recording dimensions', async () => {
    const original = await image('jpeg');
    const buffer = await sharp(original.buffer)
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const result = await validatedImage({ ...original, buffer });
    expect(result).toMatchObject({ width: 2, height: 3 });
    expect((await sharp(result.buffer).metadata()).orientation).toBeUndefined();
  });
  it('rejects images exceeding the 25 million input pixel limit', async () => {
    const buffer = await sharp({
      create: { width: 5001, height: 5000, channels: 3, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    await expect(
      validatedImage({ buffer, size: buffer.length, mimetype: 'image/png' }),
    ).rejects.toThrow('image content');
  });
});

describe('Media byte/metadata lifecycle', () => {
  const input = { altText: 'Product image', displayOrder: 0, isPrimary: true };
  function fixture() {
    const prisma = {
      product: {
        findUnique: vi.fn(async () => ({ id: 'product', status: 'DRAFT' })),
      },
      productMedia: {
        findFirst: vi.fn(async () => ({
          id: 'media',
          storageProvider: 'local',
          processingStatus: 'READY',
          mediaUrl: `/media/${'a'.repeat(32)}.png`,
        })),
      },
    };
    const catalogue = {
      saveMedia: vi.fn(async () => ({ id: 'media' })),
      removeMedia: vi.fn(async () => ({ id: 'media' })),
    };
    const storage = new MemoryImages();
    const audit = { record: vi.fn(async () => {}) };
    const service = new CatalogueMediaService(
      prisma as unknown as PrismaService,
      catalogue as unknown as CatalogueService,
      storage,
      audit as unknown as AuditService,
    );
    return { prisma, catalogue, storage, service, audit };
  }
  it('stores real sanitized bytes with a generated key before metadata and passes staff attribution', async () => {
    const f = fixture();
    await f.service.upload('product', input, await image(), actor);
    const [key, bytes] = [...f.storage.images.entries()][0]!;
    expect(key).toMatch(/^[a-f0-9]{32}\.png$/);
    expect((await sharp(bytes).metadata()).width).toBe(3);
    expect(f.catalogue.saveMedia).toHaveBeenCalledWith(
      'product',
      undefined,
      { ...input, mediaUrl: `/media/${key}` },
      actor,
      expect.objectContaining({
        storageProvider: 'local',
        width: 3,
        height: 2,
        processingStatus: 'READY',
      }),
    );
  });
  it('cleans uploaded bytes if metadata/audit transaction fails', async () => {
    const f = fixture();
    f.prisma.productMedia.findFirst.mockResolvedValueOnce(null as never);
    f.catalogue.saveMedia.mockRejectedValue(
      new ConflictException('transaction rejected'),
    );
    await expect(
      f.service.upload('product', input, await image(), actor),
    ).rejects.toThrow('transaction rejected');
    expect(f.storage.images.size).toBe(0);
  });
  it('cleans a provider upload after database failure using the generated Cloudinary identity', async () => {
    const f = fixture();
    const productId = '11111111-1111-4111-8111-111111111111';
    f.prisma.product.findUnique.mockResolvedValueOnce({
      id: productId,
      status: 'DRAFT',
    });
    Object.defineProperty(f.storage, 'provider', { value: 'cloudinary' });
    f.prisma.productMedia.findFirst.mockResolvedValueOnce(null as never);
    f.catalogue.saveMedia.mockRejectedValueOnce(
      new ConflictException('database rejected'),
    );
    const remove = vi.spyOn(f.storage, 'remove').mockResolvedValueOnce();
    await expect(
      f.service.upload(productId, input, await image(), actor),
    ).rejects.toThrow('database rejected');
    expect(remove).toHaveBeenCalledWith(
      expect.stringMatching(
        /^cloudinary:shubhamkriti\/products\/11111111-1111-4111-8111-111111111111\/[a-f0-9]{32}\.png$/,
      ),
    );
  });
  it('keeps bytes if a lost database acknowledgement may have followed a commit', async () => {
    const f = fixture();
    f.catalogue.saveMedia.mockRejectedValue(
      new Error('connection lost after commit'),
    );
    await expect(
      f.service.upload('product', input, await image(), actor),
    ).resolves.toMatchObject({ id: 'media' });
    expect(f.storage.images.size).toBe(1);
  });
  it('returns a committed upload even when the caller disconnects during persistence', async () => {
    const f = fixture();
    const disconnected = new AbortController();
    f.catalogue.saveMedia.mockImplementationOnce(async () => {
      disconnected.abort();
      return { id: 'committed' };
    });
    const file = await image();
    await expect(
      withMediaDeadline(
        60_000,
        () => f.service.upload('product', input, file, actor),
        disconnected.signal,
      ),
    ).resolves.toEqual({ id: 'committed' });
    expect(f.storage.images.size).toBe(1);
  });
  it('persists cloud uploads as PENDING without invoking publication in the request', async () => {
    const f = fixture();
    const productId = '11111111-1111-4111-8111-111111111111';
    f.prisma.product.findUnique.mockResolvedValueOnce({
      id: productId,
      status: 'ACTIVE',
    });
    Object.defineProperty(f.storage, 'provider', { value: 'cloudinary' });
    const stored = {
      storageProvider: 'cloudinary' as const,
      cloudinaryAssetId: 'asset',
      cloudinaryPublicId: `shubhamkriti/products/${productId}/${'a'.repeat(32)}`,
      version: 1,
      deliveryType: 'authenticated' as const,
      width: 3,
      height: 2,
      format: 'png',
      byteSize: 100,
      processingStatus: 'READY' as const,
    };
    vi.spyOn(f.storage, 'put').mockResolvedValueOnce(stored as never);
    await expect(
      f.service.upload(productId, input, await image(), actor),
    ).resolves.toEqual({ id: 'media' });
    expect(f.catalogue.saveMedia).toHaveBeenCalledWith(
      productId,
      undefined,
      expect.any(Object),
      actor,
      { ...stored, processingStatus: 'PENDING' },
    );
  });
  it('defers cleanup if the database cannot establish whether metadata committed', async () => {
    const f = fixture();
    f.catalogue.saveMedia.mockRejectedValue(new Error('database unavailable'));
    f.prisma.productMedia.findFirst.mockRejectedValueOnce(
      new Error('database unavailable'),
    );
    await expect(
      f.service.upload('product', input, await image(), actor),
    ).rejects.toThrow('database unavailable');
    expect(f.storage.images.size).toBe(1);
  });
  it('retains bytes after an uncertain DB error even if an immediate read cannot yet see the commit', async () => {
    const f = fixture();
    f.catalogue.saveMedia.mockRejectedValueOnce(
      new Error('connection lost during COMMIT'),
    );
    f.prisma.productMedia.findFirst.mockResolvedValueOnce(null as never);
    await expect(
      f.service.upload('product', input, await image(), actor),
    ).rejects.toThrow('connection lost');
    expect(f.storage.images.size).toBe(1);
  });
  it('does not write metadata when storage fails', async () => {
    const f = fixture();
    vi.spyOn(f.storage, 'put').mockRejectedValue(
      new ServiceUnavailableException(),
    );
    await expect(
      f.service.upload('product', input, await image(), actor),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(f.catalogue.saveMedia).not.toHaveBeenCalled();
  });
  it('does not delete bytes when metadata deletion rolls back', async () => {
    const f = fixture();
    f.storage.images.set(`${'a'.repeat(32)}.png`, Buffer.from('retained'));
    f.catalogue.removeMedia.mockRejectedValue(new Error('audit failed'));
    await expect(f.service.remove('product', 'media', actor)).rejects.toThrow(
      'audit failed',
    );
    expect(f.storage.images.size).toBe(1);
  });
  it('physically removes bytes after committed metadata removal', async () => {
    const f = fixture();
    f.storage.images.set(`${'a'.repeat(32)}.png`, Buffer.from('removed'));
    await f.service.remove('product', 'media', actor);
    expect(f.storage.images.size).toBe(0);
  });
  it('rejects arbitrary path registration and invalid storage lookup keys', async () => {
    const f = fixture();
    expect(() =>
      f.service.register(
        'product',
        { ...input, mediaUrl: '/media/pretend.png' },
        actor,
      ),
    ).toThrow('multipart');
    await expect(f.service.read('../secrets')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(f.prisma.productMedia.findFirst).not.toHaveBeenCalled();
  });
  it('uses the stored format for preview content type', async () => {
    const f = fixture();
    const key = `${'a'.repeat(32)}.png`;
    f.storage.images.set(key, Buffer.from('image bytes'));
    f.prisma.productMedia.findFirst.mockResolvedValueOnce({
      id: 'media',
      mediaUrl: `/media/${key}`,
      format: 'jpeg',
    } as never);
    expect((await f.service.read(key, actor)).mime).toBe('image/jpeg');
  });
  it.each(['PENDING', 'FAILED'])(
    'never serves %s local media anonymously',
    async (processingStatus) => {
      const f = fixture();
      const filename = `${'a'.repeat(32)}.png`;
      f.storage.images.set(filename, Buffer.from('private image'));
      f.prisma.productMedia.findFirst.mockResolvedValue({
        id: 'media',
        mediaUrl: `/media/${filename}`,
        storageProvider: 'local',
        processingStatus,
      } as never);
      const get = vi.spyOn(f.storage, 'get');
      await expect(f.service.read(filename)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(get).not.toHaveBeenCalled();
      await expect(f.service.read(filename, actor)).resolves.toMatchObject({
        mime: 'image/png',
      });
    },
  );
  it('hides drafts anonymously and requires an explicit permitted staff principal for preview', async () => {
    const f = fixture();
    const key = `${'a'.repeat(32)}.png`;
    f.storage.images.set(key, Buffer.from('private'));
    await f.service.read(key);
    expect(f.prisma.productMedia.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          product: expect.objectContaining({ status: 'ACTIVE' }),
        }),
      }),
    );
    await f.service.read(key, actor);
    expect(f.prisma.productMedia.findFirst).toHaveBeenLastCalledWith({
      where: { mediaUrl: `/media/${key}` },
      select: {
        id: true,
        mediaUrl: true,
        storageProvider: true,
        cloudinaryPublicId: true,
        format: true,
        processingStatus: true,
        deliveryType: true,
      },
    });
  });
  it.each([
    { processingStatus: 'PENDING', deliveryType: 'authenticated' },
    { processingStatus: 'PENDING', deliveryType: 'upload' },
    { processingStatus: 'READY', deliveryType: 'authenticated' },
  ])(
    'keeps $processingStatus/$deliveryType Cloudinary bytes private until publication completes',
    async (state) => {
      const f = fixture();
      const filename = `${'a'.repeat(32)}.png`;
      const reference = `cloudinary:shubhamkriti/products/11111111-1111-4111-8111-111111111111/${'a'.repeat(32)}.png`;
      f.storage.images.set(reference, Buffer.from('private image'));
      f.prisma.productMedia.findFirst.mockResolvedValue({
        id: 'media',
        mediaUrl: `/media/${filename}`,
        storageProvider: 'cloudinary',
        cloudinaryPublicId: reference.slice('cloudinary:'.length, -4),
        format: 'png',
        ...state,
      } as never);
      const get = vi.spyOn(f.storage, 'get');
      await expect(f.service.read(filename)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(get).not.toHaveBeenCalled();
      await expect(f.service.read(filename, actor)).resolves.toMatchObject({
        mime: 'image/png',
      });
      expect(get).toHaveBeenCalledOnce();
    },
  );
});

describe('Local image storage', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'shubhamkriti-images-'));
  });
  afterEach(async () => {
    if (!resolve(directory).startsWith(resolve(tmpdir()) + sep))
      throw new Error('Unsafe test cleanup path');
    await rm(directory, { recursive: true, force: true });
  });
  const key = `${'a'.repeat(32)}.png`;
  it('retrieves metadata for existing local files without requiring new database columns', async () => {
    const storage = new LocalImageStorage(
      new ConfigService({ MEDIA_STORAGE_ROOT: directory }),
    );
    const file = await image();
    await storage.put(key, file.buffer);
    expect(await storage.metadata(key)).toMatchObject({
      storageProvider: 'local',
      width: 3,
      height: 2,
      format: 'png',
      byteSize: file.buffer.length,
      processingStatus: 'READY',
    });
  });
  it('writes, reads, checks and deletes actual bytes without overwrite', async () => {
    const storage = new LocalImageStorage(
      new ConfigService({ MEDIA_STORAGE_ROOT: directory }),
    );
    expect(await storage.exists(key)).toBe(false);
    await storage.put(key, Buffer.from('image bytes'));
    expect(await storage.exists(key)).toBe(true);
    await expect(
      storage.put(key, Buffer.from('replacement')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect((await storage.get(key))!.toString()).toBe('image bytes');
    expect(await storage.keysBefore(new Date(Date.now() + 1000))).toEqual([
      key,
    ]);
    await storage.remove(key);
    expect(await storage.get(key)).toBeNull();
    await storage.remove(key);
  });
  it('rejects client filesystem paths', async () => {
    const storage = new LocalImageStorage(
      new ConfigService({ MEDIA_STORAGE_ROOT: directory }),
    );
    await expect(
      storage.put('../escape.png', Buffer.from('x')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
  it('returns a safe service error for filesystem failures', async () => {
    const file = join(directory, 'not-a-directory');
    await writeFile(file, 'blocked');
    const storage = new LocalImageStorage(
      new ConfigService({ MEDIA_STORAGE_ROOT: file }),
    );
    await expect(storage.put(key, Buffer.from('bytes'))).rejects.toThrow(
      'Image storage is unavailable',
    );
  });
});
