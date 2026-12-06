// Real local PostgreSQL, Backend, Admin and Storefront. Delivery is deliberately
// in-memory and media is local: this does not establish Resend/Cloudinary access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { DevelopmentDeliveryService } from '../dist/features/auth/delivery.service.js';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

test('GO2 real Backend staff recovery and catalogue-to-receipt coordination', { timeout: 900000 }, async t => {
  const f = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true,
    mediaConfiguration: { PASSWORD_RESET_TTL_SECONDS: 900 } });
  t.after(() => f.close());
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  await mkdir(evidence, { recursive: true });
  await writeFile(path.join(evidence, 'services.json'), JSON.stringify({ backend: f.api, admin: f.admin, storefront: f.store, database: f.database, postgres: 18, media: 'local', email: 'in-memory', productionContacted: false }, null, 2));
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  t.after(() => browser.close());
  const staff = await browser.newContext();
  const customer = await browser.newContext();
  const page = await staff.newPage();
  const shop = await customer.newPage();
  page.setDefaultTimeout(90000); shop.setDefaultTimeout(90000);
  const post = (route, data) => staff.request.post(f.admin + route, { headers: { origin: f.admin }, data });
  const apiLogin = async password => {
    const response = await fetch(f.api + '/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.user.email, password }) });
    return { status: response.status, body: await response.json() };
  };
  const loginUI = async password => {
    await page.goto(f.admin + '/login');
    await page.getByLabel('Email address').fill(f.user.email);
    await page.getByLabel('Password', { exact: false }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('navigation', { name: 'Administration' }).waitFor();
  };
  const newPassword = 'GO2-Reset-Password-123!';
  let originalSession, token, product, confirmation;
  const step = async (name, work) => {
    let failure;
    await t.test(name, async () => { try { await work(); } catch (error) { failure = error; throw error; } });
    if (failure) throw failure;
  };
  await step('real staff login and persisted Admin session survive an application restart', async () => {
    originalSession = await apiLogin(f.password); assert.equal(originalSession.status, 200);
    await loginUI(f.password);
    assert.equal((await staff.request.get(f.admin + '/api/health/ready')).status(), 200);
    await f.restartFrontend('admin');
    assert.equal((await staff.request.get(f.admin + '/api/auth/session')).status(), 200);
  });
  await step('Admin recovery creates a real database token through BFF and local delivery', async () => {
    await page.goto(f.admin + '/forgot-password');
    await page.getByLabel('Staff email').fill(f.user.email);
    await page.getByRole('button', { name: 'Request recovery link' }).click();
    await page.getByRole('status').filter({ hasText: 'If this address is eligible' }).waitFor();
    token = f.app.get(DevelopmentDeliveryService).takeResetToken(f.user.email);
    assert.ok(token); assert.equal(await f.prisma.passwordResetToken.count({ where: { adminUserId: f.user.id, consumedAt: null } }), 1);
  });
  await step('real confirmation revokes sessions, rejects old password/reuse, accepts new password', async () => {
    const response = await page.goto(f.admin + '/reset-password?token=' + token);
    assert.equal(response.headers()['referrer-policy'], 'no-referrer');
    await page.waitForURL(f.admin + '/reset-password');
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Confirm new password').fill(newPassword);
    await page.getByRole('button', { name: 'Update password' }).click();
    await page.getByRole('status').filter({ hasText: 'Your password has been updated' }).waitFor();
    assert.equal(await f.prisma.authSession.count({ where: { adminUserId: f.user.id, revokedAt: null } }), 0);
    assert.equal((await apiLogin(f.password)).status, 401);
    assert.equal((await post('/api/auth/reset-password', { token, newPassword })).status(), 400);
    await loginUI(newPassword);
    assert.ok(await f.prisma.authAuditEvent.count({ where: { eventType: 'PASSWORD_RESET_SUCCEEDED' } }));
  });
  await step('Admin BFF creates a published stock-backed product for the same live Storefront', async () => {
    const response = await post('/api/backend/admin/catalogue/products', {
      categoryId: f.category.id, name: 'GO2 integrated ring', slug: 'go2-integrated-ring', description: 'Disposable GO2 product', metalCategory: 'SILVER', fulfilmentType: 'READY_TO_SHIP', status: 'ACTIVE',
      initialVariant: { sku: 'GO2-INTEGRATED', netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1234.50' } }, makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
    });
    assert.equal(response.status(), 201); product = await response.json();
    await new InventoryService(f.prisma).stockIn(product.variants[0].id, 3);
    const publicResponse = await fetch(f.api + '/catalogue/products/' + product.slug);
    assert.equal(publicResponse.status, 200);
  });
  await step('Storefront discovers the product, reviews and confirms exactly one unpaid order', async () => {
    await shop.goto(f.store + '/products/' + product.slug);
    await shop.getByRole('button', { name: 'Add to bag', exact: true }).click();
    await shop.getByRole('link', { name: 'View bag', exact: true }).click();
    await shop.getByRole('link', { name: 'Proceed to checkout', exact: true }).click();
    await shop.getByLabel('Recipient name', { exact: true }).fill('GO2 Customer');
    await shop.getByLabel('Phone with country code', { exact: true }).fill('+919876543210');
    await shop.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await shop.getByText('Validation passed.', { exact: false }).filter({ visible: true }).waitFor();
    await shop.getByRole('button', { name: 'Confirm order', exact: true }).click();
    await shop.getByRole('heading', { name: /Order received/ }).waitFor();
    const attempt = await (await customer.request.get(f.store + '/api/checkout/attempt')).json();
    confirmation = attempt.confirmation;
    assert.equal(confirmation.orderStatus, 'AWAITING_PAYMENT'); assert.equal(confirmation.paymentStatus, 'UNPAID');
    assert.equal(confirmation.total, '1234.50'); assert.equal(await f.prisma.order.count(), 1);
    const retry = await customer.request.post(f.store + '/api/checkout/confirm', { headers: { origin: f.store }, data: { attemptId: attempt.attemptId } });
    assert.equal(retry.status(), 200); assert.equal(await f.prisma.order.count(), 1);
    const inventory = await f.prisma.inventory.findUniqueOrThrow({ where: { variantId: product.variants[0].id } });
    assert.equal(inventory.quantityOnHand, 3); assert.equal(inventory.quantityReserved, 1);
  });
  await step('receipt survives Storefront restart and Admin sees the same unpaid order', async () => {
    const route = '/orders/' + confirmation.orderId;
    await shop.goto(f.store + route); await shop.getByText(confirmation.orderId, { exact: true }).filter({ visible: true }).waitFor();
    // Leave the Next dev HMR connection before replacing its owned process.
    // The same browser context/cookies must authorize the receipt on restart.
    await shop.goto('about:blank');
    await f.restartFrontend('storefront');
    await shop.goto(f.store + route, { waitUntil: 'domcontentloaded' });
    await shop.getByText(confirmation.orderId, { exact: true }).filter({ visible: true }).waitFor();
    assert.equal((await customer.request.get(f.store + '/api' + route)).status(), 200);
    const response = await staff.request.get(f.admin + '/api/backend/admin' + route);
    assert.equal(response.status(), 200);
    const order = await response.json(); assert.equal(order.paymentStatus, 'UNPAID');
    await page.goto(f.admin + route); await page.getByText(confirmation.orderId, { exact: true }).filter({ visible: true }).waitFor();
    const outsider = await browser.newContext();
    assert.notEqual((await outsider.request.get(f.store + '/api' + route)).status(), 200); await outsider.close();
    await writeFile(path.join(evidence, 'outcome.json'), JSON.stringify({ orderId: confirmation.orderId, orderCount: await f.prisma.order.count(), status: 'AWAITING_PAYMENT', paymentStatus: 'UNPAID', reserved: 1, adminRestart: true, storefrontRestart: true, realEmail: false, realCloudinary: false }, null, 2));
  });
});
