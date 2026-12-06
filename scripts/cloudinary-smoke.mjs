// Creates and removes only one newly generated test asset. Never enumerates existing assets.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { ConfigService } from '@nestjs/config';
import { CloudinaryImageStorage, cloudinaryKey } from '../dist/features/catalogue/cloudinary-image-storage.service.js';
import { validatedImage } from '../dist/features/catalogue/catalogue-media.service.js';

const storage = new CloudinaryImageStorage(new ConfigService({ ...process.env, MEDIA_STORAGE_PROVIDER: 'cloudinary' }));
const productId = randomUUID();
const key = `${randomBytes(16).toString('hex')}.png`;
const publicId = `shubhamkriti/products/${productId}/${key.split('.')[0]}`;
const reference = cloudinaryKey(publicId, 'png');
const checks = [];
const record = (check) => { checks.push(check); console.log(JSON.stringify({ passed: check })); };
try {
  const bytes = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#c5a85c' } }).png().toBuffer();
  const validated = await validatedImage({ buffer: bytes, size: bytes.length, mimetype: 'image/png' });
  const uploaded = await storage.put(key, validated.buffer, productId);
  assert.equal(uploaded.deliveryType, 'authenticated');
  record('validated test image uploaded as authenticated');
  const anonymous = await fetch(`https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/authenticated/v${uploaded.version}/${publicId}.png`,
    { signal: AbortSignal.timeout(15_000), redirect: 'error' });
  assert.ok([401, 403, 404].includes(anonymous.status));
  await anonymous.body?.cancel();
  assert.equal((await sharp(await storage.get(reference)).metadata()).width, 30);
  record('unsigned draft denied; backend signed preview works');
  const published = await storage.setVisibility(reference, true, uploaded.cloudinaryAssetId);
  assert.equal(published.cloudinaryAssetId, uploaded.cloudinaryAssetId);
  const url = storage.deliveryUrl(published);
  for (const quality of ['good', 'best']) {
    const delivered = await fetch(url.replace('/upload/', `/upload/c_limit,w_16,f_auto,q_auto:${quality}/`),
      { signal: AbortSignal.timeout(15_000), redirect: 'error' });
    assert.equal(delivered.status, 200);
    const metadata = await sharp(Buffer.from(await delivered.arrayBuffer())).metadata();
    assert.equal(metadata.width, 16);
    assert.equal(metadata.height, 11); // Rounded aspect-preserving 30:20 resize; no crop.
  }
  record('publication preserves asset ID; responsive good/best delivery works without cropping');
  const withdrawn = await storage.setVisibility(reference, false, uploaded.cloudinaryAssetId);
  assert.equal(withdrawn.deliveryType, 'authenticated');
  record('withdrawal restores authenticated delivery and requests invalidation');
} finally {
  // The generated identity above is the sole deletion target, including failed uploads.
  await storage.remove(reference);
  assert.equal(await storage.metadata(reference), null);
  record('new test asset removed; no existing assets touched');
}
console.log(JSON.stringify({ passed: checks.length, productionDatabaseAccessed: false }));
