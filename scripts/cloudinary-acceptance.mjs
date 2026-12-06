// Explicit live acceptance only: disposable loopback DB and newly created Cloudinary assets.
// Normal automated suites mock Cloudinary and never execute this script.
import 'dotenv/config';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { integrationEnvironment } from '../browser/infrastructure.mjs';
import { CloudinaryImageStorage, mediaStorageKey } from '../dist/features/catalogue/cloudinary-image-storage.service.js';
import { MediaLifecycleService } from '../dist/features/catalogue/media-lifecycle.service.js';

const mediaConfiguration = { MEDIA_STORAGE_PROVIDER: 'cloudinary' };
for (const name of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
  assert.ok(process.env[name]?.trim(), `${name} is required in the backend environment`);
  mediaConfiguration[name] = process.env[name];
}
const evidence = path.resolve('../.tmp/cloudinary-verification');
await mkdir(evidence, { recursive: true });
process.env.BROWSER_EVIDENCE_DIR = evidence;
const checks = [];
const record = (check) => { checks.push(check); console.log(JSON.stringify({ passed: check })); };
let fixture;
let browser;
let product;
const created = [];
try {
  fixture = await integrationEnvironment({ isolatedPorts: true, mediaConfiguration });
  record('disposable PostgreSQL migration and three applications started');
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }) });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('dialog', dialog => dialog.accept());
  await page.goto(`${fixture.admin}/login`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.getByLabel('Email address').fill(fixture.user.email);
  await page.getByLabel('Password', { exact: false }).fill(fixture.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('navigation', { name: 'Administration' }).waitFor({ timeout: 60000 });
  const request = (route, method, body) => page.evaluate(async ({ route, method, body }) => {
    const response = await fetch(route, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }, { route, method, body });
  const result = await request('/api/backend/admin/catalogue/products', 'POST', {
    categoryId: fixture.category.id, name: 'Cloudinary acceptance ring', description: 'Disposable image acceptance fixture',
    metalCategory: 'SILVER', fulfilmentType: 'MADE_TO_ORDER', status: 'DRAFT',
    initialVariant: { sku: 'CLOUDINARY-ACCEPTANCE', netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000' } },
    makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
  });
  assert.equal(result.status, 201);
  product = result.data;
  await page.goto(`${fixture.admin}/products/${product.id}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  const photography = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Product photography', exact: true }) });
  await photography.getByLabel(/^Product image\b/).setInputFiles({ name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('invalid image') });
  await photography.getByLabel('Image alt text').fill('Acceptance ring');
  const invalidResponse = page.waitForResponse(response => response.url().endsWith('/media/upload') && response.request().method() === 'POST');
  await photography.getByRole('button', { name: 'Upload image', exact: true }).click();
  assert.equal((await invalidResponse).status(), 415);
  await photography.getByRole('alert').waitFor();
  record('Admin displays upload validation failure');
  const bytes = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#c5a85c' } }).png().toBuffer();
  let uploadCount = 0;
  page.on('request', req => { if (req.url().endsWith('/media/upload') && req.method() === 'POST') uploadCount++; });
  async function upload(order) {
    await photography.getByLabel(/^Product image\b/).setInputFiles({ name: 'acceptance.png', mimeType: 'image/png', buffer: bytes });
    await photography.getByLabel('Image alt text').fill(`Acceptance ring ${order}`);
    const response = page.waitForResponse(value => value.url().endsWith('/media/upload') && value.request().method() === 'POST', { timeout: 120000 });
    await photography.getByRole('button', { name: 'Upload image', exact: true }).evaluate(button => {
      button.form.requestSubmit(); button.form.requestSubmit();
    });
    const received = await response;
    assert.equal(received.status(), 201, await received.text());
    const row = await fixture.prisma.productMedia.findUniqueOrThrow({ where: { id: (await received.json()).id } });
    created.push(row);
    assert.equal(row.storageProvider, 'cloudinary');
    assert.equal(row.deliveryType, 'authenticated');
    assert.equal(row.width, 120);
    assert.equal(row.height, 80);
    assert.ok(row.cloudinaryAssetId && row.cloudinaryPublicId && row.version && row.byteSize);
    await photography.locator('.media-card').nth(order).locator('img').waitFor();
    await page.waitForFunction(index => {
      const image = document.querySelectorAll('.media-card img')[index];
      return image?.complete && image.naturalWidth > 0;
    }, order, { timeout: 60000 });
    return row;
  }
  const first = await upload(0);
  assert.equal(uploadCount, 1);
  assert.equal((await fetch(`${fixture.api}${first.mediaUrl}`)).status, 404);
  record('Admin uploads a validated Cloudinary image once, persists identity and previews a private draft');
  const second = await upload(1);
  assert.equal(uploadCount, 2);
  const secondCard = photography.locator('.media-card').nth(1);
  await secondCard.getByLabel('Primary image', { exact: true }).check();
  const saved = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith(`/media/${second.id}`));
  await secondCard.getByRole('button', { name: 'Save image', exact: true }).click();
  assert.equal((await saved).status(), 200);
  const ordered = await fixture.prisma.productMedia.findMany({ where: { productId: product.id }, orderBy: { displayOrder: 'asc' } });
  assert.deepEqual(ordered.map(image => [image.displayOrder, image.isPrimary]), [[0, false], [1, true]]);
  record('Admin preserves ordering and changes the primary image');
  assert.equal((await request(`/api/backend/admin/catalogue/products/${product.id}`, 'PATCH', { status: 'ACTIVE' })).status, 200);
  // Test mode disables automatic scheduling. Drive the existing worker only after
  // the HTTP commit response; this explicit live script is never a normal test.
  const publicationDeadline = Date.now() + 180_000;
  let published;
  do {
    await fixture.app.get(MediaLifecycleService).run();
    published = await fixture.prisma.productMedia.findUniqueOrThrow({ where: { id: second.id } });
    if (published.deliveryType === 'upload' && published.processingStatus === 'READY') break;
    assert.ok(Date.now() < publicationDeadline, 'Lifecycle worker did not publish within acceptance deadline');
    await delay(1_000);
  } while (true);
  assert.equal(published.deliveryType, 'upload');
  assert.equal(published.processingStatus, 'READY');
  assert.equal(published.cloudinaryAssetId, second.cloudinaryAssetId);
  const customer = await context.newPage();
  await customer.goto(`${fixture.store}/products`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  const listing = customer.locator('.product-card img').first();
  await listing.waitFor();
  await customer.waitForFunction(() => { const image = document.querySelector('.product-card img'); return image?.complete && image.naturalWidth > 0; }, undefined, { timeout: 60000 });
  assert.match(await listing.getAttribute('srcset'), /w_\d+,f_auto,q_auto:good/);
  assert.equal(await listing.getAttribute('loading'), 'lazy');
  await customer.goto(`${fixture.store}/products/${product.slug}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await customer.waitForFunction(() => { const image = document.querySelector('.detail-photo img'); return image?.complete && image.naturalWidth > 0; }, undefined, { timeout: 60000 });
  const main = customer.locator('.detail-photo img');
  assert.match(await main.getAttribute('srcset'), /q_auto:best/);
  assert.equal(await main.evaluate(image => getComputedStyle(image).objectFit), 'contain');
  assert.equal(await customer.locator('.thumbnails img[loading="lazy"]').count(), 2);
  await customer.screenshot({ path: path.join(evidence, 'cloudinary-storefront.png'), fullPage: true });
  await page.screenshot({ path: path.join(evidence, 'cloudinary-admin.png'), fullPage: true });
  record('Storefront listing and detail render real Cloudinary responsive images with automatic format, quality and full visibility');
  await page.reload({ waitUntil: 'domcontentloaded' });
  const deleting = page.waitForResponse(response => response.request().method() === 'DELETE' && response.url().endsWith(`/media/${second.id}`), { timeout: 120000 });
  await photography.locator('.media-card').nth(1).getByRole('button', { name: 'Delete image', exact: true }).click();
  assert.equal((await deleting).status(), 200);
  assert.equal(await fixture.prisma.productMedia.findUnique({ where: { id: second.id } }), null);
  const cloud = fixture.app.get(CloudinaryImageStorage);
  assert.equal(await cloud.metadata(mediaStorageKey(second)), null);
  assert.equal((await fixture.prisma.productMedia.findUniqueOrThrow({ where: { id: first.id } })).isPrimary, true);
  record('Admin deletion removes the Cloudinary asset and metadata and selects the remaining primary');
} finally {
  try {
    if (fixture) {
      const cloud = fixture.app.get(CloudinaryImageStorage);
      const rows = product ? await fixture.prisma.productMedia.findMany({ where: { productId: product.id } }) : [];
      const owned = new Map([...created, ...rows].map(row => [row.id, row]));
      for (const row of owned.values()) await cloud.remove(mediaStorageKey(row), row.cloudinaryAssetId);
    }
  } finally {
    if (browser) await browser.close();
    if (fixture) await fixture.close();
    await writeFile(path.join(evidence, 'live-acceptance.json'), JSON.stringify({ checks, passed: checks.length, productionDatabaseAccessed: false }, null, 2));
  }
}
console.log(JSON.stringify({ completed: true, checks: checks.length, productionDatabaseAccessed: false }));
