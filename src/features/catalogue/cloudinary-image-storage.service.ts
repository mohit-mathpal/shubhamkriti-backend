import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mediaOperationSignal } from './media-deadline.js';
import {
  ImageStorage,
  LocalImageStorage,
  IMAGE_KEY,
  type StoredImage,
} from './image-storage.service.js';

const PREFIX = 'shubhamkriti/products/';
const PUBLIC_ID =
  /^shubhamkriti\/products\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[a-f0-9]{32}$/;
const CLOUD_KEY =
  /^cloudinary:(shubhamkriti\/products\/[0-9a-f-]{36}\/[a-f0-9]{32})\.(jpg|jpeg|png|webp)$/;
const HOMEPAGE_PUBLIC_ID = /^shubhamkriti\/homepage\/[a-f0-9]{32}$/;
type DeliveryType = 'authenticated' | 'upload';
interface Resource {
  public_id: string;
  asset_id: string;
  version: number;
  width: number;
  height: number;
  format: string;
  bytes: number;
  type: DeliveryType;
  created_at: string;
}

export function cloudinaryKey(publicId: string, format: string) {
  if (!PUBLIC_ID.test(publicId) || !/^(jpg|jpeg|png|webp)$/.test(format))
    throw new Error('Invalid Cloudinary image identity');
  return `cloudinary:${publicId}.${format}`;
}

export function mediaStorageKey(media: {
  mediaUrl: string;
  storageProvider?: string;
  cloudinaryPublicId?: string | null;
  format?: string | null;
}) {
  if (
    media.storageProvider !== 'cloudinary' &&
    !media.mediaUrl.startsWith('/media/')
  )
    throw new Error('Invalid local media URL');
  return media.storageProvider === 'cloudinary'
    ? cloudinaryKey(media.cloudinaryPublicId ?? '', media.format ?? '')
    : media.mediaUrl.slice('/media/'.length);
}

@Injectable()
export class CloudinaryImageStorage {
  private readonly logger = new Logger(CloudinaryImageStorage.name);
  private readonly cloud: string;
  private readonly apiKey: string;
  private readonly secret: string;
  private readonly reconciliationEnabled: boolean;
  constructor(config: ConfigService) {
    this.cloud = config.get<string>('CLOUDINARY_CLOUD_NAME')?.trim() ?? '';
    this.apiKey = config.get<string>('CLOUDINARY_API_KEY')?.trim() ?? '';
    this.secret = config.get<string>('CLOUDINARY_API_SECRET')?.trim() ?? '';
    // This flag is an operational gate, not proof of account ownership. Keep it
    // off until a dedicated account per environment has been independently verified.
    this.reconciliationEnabled =
      String(config.get('CLOUDINARY_RECONCILIATION_ENABLED') ?? 'false') ===
      'true';
    if (
      config.get('MEDIA_STORAGE_PROVIDER') === 'cloudinary' &&
      !this.configured
    )
      throw new Error(
        'Cloudinary requires CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET',
      );
  }
  get configured() {
    return (
      /^[a-zA-Z0-9_-]+$/.test(this.cloud) && !!this.apiKey && !!this.secret
    );
  }
  private identity(key: string) {
    const match = CLOUD_KEY.exec(key);
    if (!match || !PUBLIC_ID.test(match[1]!))
      throw new Error('Invalid Cloudinary storage key');
    return { publicId: match[1]!, format: match[2]! };
  }
  private signed(parameters: Record<string, string>) {
    const values = {
      ...parameters,
      timestamp: String(Math.floor(Date.now() / 1000)),
    };
    const canonical = Object.keys(values)
      .sort()
      .map((key) => `${key}=${values[key as keyof typeof values]}`)
      .join('&');
    return {
      ...values,
      api_key: this.apiKey,
      signature: createHash('sha256')
        .update(canonical + this.secret)
        .digest('hex'),
    };
  }
  private async request(path: string, init: RequestInit, missing = false) {
    if (!this.configured)
      throw new ServiceUnavailableException(
        'Cloudinary storage is not configured',
      );
    try {
      const response = await fetch(
        `https://api.cloudinary.com/v1_1/${this.cloud}/${path}`,
        {
          ...init,
          signal: mediaOperationSignal(),
          redirect: 'error',
        },
      );
      if (missing && response.status === 404) return null;
      if (!response.ok) throw new Error('Provider request failed');
      const value: unknown = await response.json();
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid provider response');
      return value as Record<string, unknown>;
    } catch {
      // Do not propagate provider URLs, credentials, signatures or response bodies.
      throw new ServiceUnavailableException(
        'Cloudinary outcome could not be confirmed. Refresh the product before retrying.',
      );
    }
  }
  private post(
    action: string,
    parameters: Record<string, string>,
    data?: Buffer,
  ) {
    const body = new FormData();
    for (const [key, value] of Object.entries(this.signed(parameters)))
      body.set(key, value);
    if (data) body.set('file', new Blob([new Uint8Array(data)]), 'image');
    return this.request(`image/${action}`, { method: 'POST', body });
  }
  private resource(value: Record<string, unknown>, publicId: string): Resource {
    if (
      value.public_id !== publicId ||
      (!PUBLIC_ID.test(publicId) && !HOMEPAGE_PUBLIC_ID.test(publicId)) ||
      typeof value.asset_id !== 'string' ||
      !value.asset_id ||
      !['authenticated', 'upload'].includes(String(value.type)) ||
      !['jpg', 'jpeg', 'png', 'webp'].includes(String(value.format)) ||
      !['version', 'width', 'height', 'bytes'].every(
        (key) => Number.isSafeInteger(value[key]) && Number(value[key]) > 0,
      )
    )
      throw new ServiceUnavailableException(
        'Cloudinary returned invalid image metadata',
      );
    return value as unknown as Resource;
  }
  private stored(resource: Resource): StoredImage {
    return {
      storageProvider: 'cloudinary',
      cloudinaryPublicId: resource.public_id,
      cloudinaryAssetId: resource.asset_id,
      version: resource.version,
      deliveryType: resource.type,
      width: resource.width,
      height: resource.height,
      format: resource.format,
      byteSize: resource.bytes,
      processingStatus: 'READY',
    };
  }
  async put(key: string, data: Buffer, productId: string) {
    if (!IMAGE_KEY.test(key)) throw new Error('Invalid storage key');
    const publicId = `${PREFIX}${productId}/${key.replace(/\.[^.]+$/, '')}`;
    cloudinaryKey(publicId, key.split('.').at(-1)!);
    // Originals start private even for ACTIVE products. Publication happens after DB commit.
    return this.stored(await this.upload(publicId, data, 'authenticated'));
  }
  async putHomepage(publicId: string, data: Buffer) {
    if (!HOMEPAGE_PUBLIC_ID.test(publicId))
      throw new Error('Invalid homepage image identity');
    const image = await this.upload(publicId, data, 'upload');
    return this.publicUrl(image.version, image.public_id, image.format);
  }
  private async upload(publicId: string, data: Buffer, type: DeliveryType) {
    const result = await this.post(
      'upload',
      {
        public_id: publicId,
        type,
        overwrite: 'false',
        unique_filename: 'false',
        use_filename: 'false',
      },
      data,
    );
    const resource = this.resource(result!, publicId);
    if (resource.type !== type || result?.existing === true)
      throw new ServiceUnavailableException(
        'Cloudinary did not create the image',
      );
    return resource;
  }
  async metadata(key: string): Promise<StoredImage | null> {
    const { publicId } = this.identity(key);
    for (const type of ['authenticated', 'upload'] as const) {
      const result = await this.request(
        `resources/image/${type}/${encodeURIComponent(publicId)}`,
        {
          headers: {
            Authorization: `Basic ${Buffer.from(`${this.apiKey}:${this.secret}`).toString('base64')}`,
          },
        },
        true,
      );
      if (result) return this.stored(this.resource(result, publicId));
    }
    return null;
  }
  deliveryUrl(image: StoredImage) {
    cloudinaryKey(image.cloudinaryPublicId!, image.format);
    if (
      image.deliveryType !== 'upload' ||
      !Number.isSafeInteger(image.version) ||
      image.version! <= 0
    )
      throw new Error('Image is not public');
    return this.publicUrl(
      image.version!,
      image.cloudinaryPublicId!,
      image.format,
    );
  }
  private publicUrl(version: number, publicId: string, format: string) {
    return `https://res.cloudinary.com/${this.cloud}/image/upload/v${version}/${publicId}.${format}`;
  }
  async get(key: string) {
    const image = await this.metadata(key);
    if (!image) return null;
    // Signed original URL is used server-to-server only; browser previews use /media/:key.
    const path = `${image.cloudinaryPublicId}.${image.format}`;
    const signature = createHash('sha1')
      .update(path + this.secret)
      .digest('base64url')
      .slice(0, 8);
    const url = `https://res.cloudinary.com/${this.cloud}/image/${image.deliveryType}/s--${signature}--/v${image.version}/${path}`;
    try {
      const response = await fetch(url, {
        signal: mediaOperationSignal(),
        redirect: 'error',
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Download failed');
      return Buffer.from(await response.arrayBuffer());
    } catch {
      throw new ServiceUnavailableException(
        'Cloudinary image storage is unavailable; please retry',
      );
    }
  }
  async remove(key: string, expectedAssetId?: string) {
    const { publicId } = this.identity(key);
    if (expectedAssetId) {
      const current = await this.metadata(key);
      if (!current) return;
      if (current.cloudinaryAssetId !== expectedAssetId)
        throw new ServiceUnavailableException(
          'Cloudinary asset identity does not match stored media',
        );
    }
    // Scope is generated product IDs only, never a client URL. Both types cover interrupted moves.
    for (const type of ['authenticated', 'upload'] as const) {
      await this.destroy(publicId, type);
    }
  }
  removeHomepage(publicId: string) {
    if (!HOMEPAGE_PUBLIC_ID.test(publicId))
      throw new Error('Invalid homepage image identity');
    return this.destroy(publicId, 'upload');
  }
  private async destroy(publicId: string, type: DeliveryType) {
    const result = await this.post('destroy', {
      public_id: publicId,
      type,
      invalidate: 'true',
    });
    if (!['ok', 'not found'].includes(String(result?.result)))
      throw new ServiceUnavailableException(
        'Cloudinary image deletion is pending; please retry',
      );
  }
  async setVisibility(
    key: string,
    publicImage: boolean,
    expectedAssetId?: string,
  ) {
    const current = await this.metadata(key);
    if (!current)
      throw new ServiceUnavailableException('Cloudinary image is missing');
    if (expectedAssetId && current.cloudinaryAssetId !== expectedAssetId)
      throw new ServiceUnavailableException(
        'Cloudinary asset identity does not match stored media',
      );
    const desired = publicImage ? 'upload' : 'authenticated';
    if (current.deliveryType === desired) return current;
    const result = await this.post('rename', {
      from_public_id: current.cloudinaryPublicId!,
      to_public_id: current.cloudinaryPublicId!,
      type: current.deliveryType!,
      to_type: desired,
      overwrite: 'false',
      invalidate: 'true',
    });
    const updated = this.stored(
      this.resource(result!, current.cloudinaryPublicId!),
    );
    if (
      updated.cloudinaryAssetId !== current.cloudinaryAssetId ||
      updated.deliveryType !== desired
    )
      throw new ServiceUnavailableException(
        'Cloudinary image visibility update is pending',
      );
    return updated;
  }
  async keysBefore(date: Date) {
    if (!this.reconciliationEnabled) {
      this.logger.warn(
        'Cloudinary orphan scan skipped: environment ownership must be verified before enabling reconciliation',
      );
      return [];
    }
    const keys = new Set<string>();
    for (const type of ['authenticated', 'upload'] as const) {
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const query = new URLSearchParams({
          prefix: PREFIX,
          max_results: '500',
          ...(cursor ? { next_cursor: cursor } : {}),
        });
        const page = await this.request(`resources/image/${type}?${query}`, {
          headers: {
            Authorization: `Basic ${Buffer.from(`${this.apiKey}:${this.secret}`).toString('base64')}`,
          },
        });
        if (!Array.isArray(page?.resources))
          throw new ServiceUnavailableException(
            'Invalid Cloudinary resource listing',
          );
        for (const value of page.resources as Resource[]) {
          if (
            PUBLIC_ID.test(value.public_id) &&
            new Date(value.created_at) < date
          )
            keys.add(cloudinaryKey(value.public_id, value.format));
        }
        cursor =
          typeof page.next_cursor === 'string' ? page.next_cursor : undefined;
        if (cursor && seen.has(cursor))
          throw new ServiceUnavailableException(
            'Invalid Cloudinary pagination',
          );
        if (cursor) seen.add(cursor);
      } while (cursor);
    }
    return [...keys];
  }
}

// Provider selection applies to new uploads. Existing rows always use their own provider.
@Injectable()
export class ConfiguredImageStorage extends ImageStorage {
  override readonly provider: 'local' | 'cloudinary';
  constructor(
    config: ConfigService,
    private readonly local: LocalImageStorage,
    private readonly cloud: CloudinaryImageStorage,
  ) {
    super();
    const selected = config.get<string>('MEDIA_STORAGE_PROVIDER') ?? 'local';
    if (selected !== 'local' && selected !== 'cloudinary')
      throw new Error('Unsupported image storage provider');
    this.provider = selected;
  }
  put(key: string, data: Buffer, productId?: string) {
    return this.provider === 'cloudinary'
      ? this.cloud.put(key, data, productId!)
      : this.local.put(key, data);
  }
  get(key: string) {
    return key.startsWith('cloudinary:')
      ? this.cloud.get(key)
      : this.local.get(key);
  }
  async exists(key: string) {
    return key.startsWith('cloudinary:')
      ? !!(await this.cloud.metadata(key))
      : this.local.exists(key);
  }
  remove(key: string, expectedAssetId?: string) {
    return key.startsWith('cloudinary:')
      ? this.cloud.remove(key, expectedAssetId)
      : this.local.remove(key);
  }
  override metadata(key: string) {
    return key.startsWith('cloudinary:')
      ? this.cloud.metadata(key)
      : this.local.metadata(key);
  }
  async keysBefore(date: Date) {
    return [
      ...(await this.local.keysBefore(date)),
      ...(this.cloud.configured ? await this.cloud.keysBefore(date) : []),
    ];
  }
}
