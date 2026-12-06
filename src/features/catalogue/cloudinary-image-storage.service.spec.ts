import { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  CloudinaryImageStorage,
  ConfiguredImageStorage,
  cloudinaryKey,
} from './cloudinary-image-storage.service.js';
import { LocalImageStorage } from './image-storage.service.js';
import { withMediaDeadline } from './media-deadline.js';

const productId = '11111111-1111-4111-8111-111111111111';
const key = `${'a'.repeat(32)}.png`;
const publicId = `shubhamkriti/products/${productId}/${'a'.repeat(32)}`;
const reference = cloudinaryKey(publicId, 'png');
const credentials = {
  CLOUDINARY_CLOUD_NAME: 'test-cloud',
  CLOUDINARY_API_KEY: 'test-key',
  CLOUDINARY_API_SECRET: 'test-secret',
  CLOUDINARY_RECONCILIATION_ENABLED: 'true',
};
const resource = (type: 'authenticated' | 'upload' = 'authenticated') => ({
  public_id: publicId,
  asset_id: 'immutable-asset-id',
  version: 1795900000,
  width: 30,
  height: 20,
  format: 'png',
  bytes: 400,
  type,
  created_at: '2026-01-01T00:00:00Z',
});
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status });

describe('Cloudinary image provider', () => {
  afterEach(() => vi.unstubAllGlobals());
  const provider = () =>
    new CloudinaryImageStorage(new ConfigService(credentials));

  it('rejects orphan scans by default when environment ownership has not been established', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const cloud = new CloudinaryImageStorage(
      new ConfigService({
        ...credentials,
        CLOUDINARY_RECONCILIATION_ENABLED: undefined,
      }),
    );
    expect(await cloud.keysBefore(new Date())).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uploads bytes privately with a signed immutable product identity and returns stored metadata', async () => {
    const fetcher = vi.fn(async () => response(resource()));
    vi.stubGlobal('fetch', fetcher);
    const result = await provider().put(
      key,
      Buffer.from('validated bytes'),
      productId,
    );
    expect(result).toMatchObject({
      storageProvider: 'cloudinary',
      cloudinaryPublicId: publicId,
      cloudinaryAssetId: 'immutable-asset-id',
      deliveryType: 'authenticated',
      width: 30,
      height: 20,
      version: 1795900000,
      byteSize: 400,
      processingStatus: 'READY',
    });
    const [url, options] = fetcher.mock.calls[0]! as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe('https://api.cloudinary.com/v1_1/test-cloud/image/upload');
    const form = options.body as FormData;
    expect(form.get('public_id')).toBe(publicId);
    expect(form.get('type')).toBe('authenticated');
    expect(form.get('overwrite')).toBe('false');
    const values = [...form.entries()]
      .filter(([name]) => !['file', 'api_key', 'signature'].includes(name))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => {
        if (typeof value !== 'string')
          throw new Error('Expected signed string parameter');
        return `${name}=${value}`;
      })
      .join('&');
    expect(form.get('signature')).toBe(
      createHash('sha256')
        .update(values + credentials.CLOUDINARY_API_SECRET)
        .digest('hex'),
    );
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect(JSON.stringify(result)).not.toContain(
      credentials.CLOUDINARY_API_SECRET,
    );
  });

  it('looks up metadata and handles both delivery types without treating provider errors as missing', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response({}, 404))
      .mockResolvedValueOnce(response(resource('upload')));
    vi.stubGlobal('fetch', fetcher);
    expect(await provider().metadata(reference)).toMatchObject({
      deliveryType: 'upload',
      cloudinaryAssetId: 'immutable-asset-id',
    });
    expect(fetcher.mock.calls[0]![0]).toContain(
      '/resources/image/authenticated/',
    );
    expect(fetcher.mock.calls[1]![0]).toContain('/resources/image/upload/');
    fetcher.mockResolvedValueOnce(response({ error: 'secret details' }, 429));
    await expect(provider().metadata(reference)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('downloads authenticated bytes through a backend-only signed original URL', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(resource()))
      .mockResolvedValueOnce(new Response('image bytes'));
    vi.stubGlobal('fetch', fetcher);
    expect((await provider().get(reference))?.toString()).toBe('image bytes');
    expect(fetcher.mock.calls[1]![0]).toMatch(
      /\/image\/authenticated\/s--[\w-]{8}--\/v1795900000\//,
    );
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ redirect: 'error' });
  });

  it('deletes only scoped generated identities and requests CDN invalidation for both types', async () => {
    const fetcher = vi.fn(async () => response({ result: 'ok' }));
    vi.stubGlobal('fetch', fetcher);
    await provider().remove(reference);
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, options] of fetcher.mock.calls as unknown as [
      string,
      RequestInit,
    ][]) {
      expect((options.body as FormData).get('invalidate')).toBe('true');
      expect((options.body as FormData).get('public_id')).toBe(publicId);
    }
    await expect(
      provider().remove('cloudinary:another-application/asset.png'),
    ).rejects.toThrow('Invalid Cloudinary');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('moves visibility without changing immutable asset identity and invalidates old delivery', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(resource()))
      .mockResolvedValueOnce(response(resource('upload')));
    vi.stubGlobal('fetch', fetcher);
    const result = await provider().setVisibility(
      reference,
      true,
      'immutable-asset-id',
    );
    const form = fetcher.mock.calls[1]![1].body as FormData;
    expect(form.get('from_public_id')).toBe(publicId);
    expect(form.get('to_public_id')).toBe(publicId);
    expect(form.get('to_type')).toBe('upload');
    expect(form.get('invalidate')).toBe('true');
    expect(result.cloudinaryAssetId).toBe('immutable-asset-id');
    expect(provider().deliveryUrl(result)).toBe(
      `https://res.cloudinary.com/test-cloud/image/upload/v1795900000/${publicId}.png`,
    );
  });

  it('rejects a changed asset identity before deletion', async () => {
    const fetcher = vi.fn().mockResolvedValue(response(resource()));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      provider().remove(reference, 'different-asset'),
    ).rejects.toThrow('identity');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('maps invalid remote credentials to a useful error without leaking credentials', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          response(
            { error: { message: credentials.CLOUDINARY_API_SECRET } },
            401,
          ),
        ),
    );
    await expect(
      provider().put(key, Buffer.from('bytes'), productId),
    ).rejects.toThrow('Cloudinary outcome could not be confirmed');
  });

  it('fails clearly when Cloudinary is selected without configuration', () => {
    expect(
      () =>
        new CloudinaryImageStorage(
          new ConfigService({ MEDIA_STORAGE_PROVIDER: 'cloudinary' }),
        ),
    ).toThrow('CLOUDINARY_CLOUD_NAME');
  });
  it('bounds Cloudinary upload time by the remaining request budget and never replays it', async () => {
    const fetcher = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener(
            'abort',
            () => reject(new Error('provider timeout')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', fetcher);
    await expect(
      withMediaDeadline(
        100,
        () => provider().put(key, Buffer.from('bytes'), productId),
        undefined,
        0,
      ),
    ).rejects.toThrow('outcome could not be confirmed');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('refuses to publish a different asset occupying a stored public ID', async () => {
    const fetcher = vi.fn().mockResolvedValue(response(resource()));
    vi.stubGlobal('fetch', fetcher);
    await expect(
      provider().setVisibility(reference, true, 'different-id'),
    ).rejects.toThrow('identity');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('paginates both types and limits orphan candidates to this application and the grace period', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        response({ resources: [resource()], next_cursor: 'page-two' }),
      )
      .mockResolvedValueOnce(
        response({
          resources: [
            { ...resource(), public_id: 'another-app/image' },
            {
              ...resource(),
              public_id: publicId.replace(
                'shubhamkriti/products/',
                'shubhamkriti/staging/products/',
              ),
            },
            {
              ...resource(),
              public_id: publicId.replace(
                'shubhamkriti/products/',
                'shubhamkriti/production/products/',
              ),
            },
            {
              ...resource(),
              public_id: publicId.replace('a'.repeat(32), 'b'.repeat(32)),
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
        }),
      )
      .mockResolvedValueOnce(response({ resources: [resource('upload')] }));
    vi.stubGlobal('fetch', fetcher);
    expect(await provider().keysBefore(new Date('2026-11-29'))).toEqual([
      reference,
    ]);
    expect(fetcher.mock.calls[1]![0]).toContain('next_cursor=page-two');
    expect(fetcher.mock.calls[2]![0]).toContain('/resources/image/upload?');
  });

  it('rejects malformed upload responses and sanitizes network failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(response({ ...resource(), public_id: 'wrong' })),
    );
    await expect(
      provider().put(key, Buffer.from('bytes'), productId),
    ).rejects.toThrow('invalid image metadata');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error(credentials.CLOUDINARY_API_SECRET)),
    );
    await expect(
      provider().put(key, Buffer.from('bytes'), productId),
    ).rejects.toThrow('Cloudinary outcome could not be confirmed');
  });

  it('keeps existing local assets routed locally when Cloudinary is selected', async () => {
    const config = new ConfigService({
      ...credentials,
      MEDIA_STORAGE_PROVIDER: 'cloudinary',
    });
    const local = new LocalImageStorage(config);
    const get = vi.spyOn(local, 'get').mockResolvedValue(Buffer.from('legacy'));
    const storage = new ConfiguredImageStorage(
      config,
      local,
      new CloudinaryImageStorage(config),
    );
    expect((await storage.get(key))!.toString()).toBe('legacy');
    expect(get).toHaveBeenCalledWith(key);
    expect(storage.provider).toBe('cloudinary');
  });
});
