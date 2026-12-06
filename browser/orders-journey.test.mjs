import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConfigService } from '@nestjs/config';
import { chromium } from 'playwright-core';
import { Prisma } from '../dist/generated/prisma/client.js';
import { CheckoutService } from '../dist/features/checkout/checkout.service.js';
import { CheckoutPriceAcknowledgementService } from '../dist/features/checkout/checkout-price-acknowledgement.service.js';
import { OrderExpiryService } from '../dist/features/checkout/order-expiry.service.js';
import { CartService } from '../dist/features/cart/cart.service.js';
import { PricingService } from '../dist/features/pricing/pricing.service.js';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

test('staff Orders overview and historical detail use real Backend, PostgreSQL and live permissions', { timeout: 900000 }, async t => {
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  assert.ok(evidence, 'An isolated evidence directory is required');
  await mkdir(evidence, { recursive: true });
  let f; let browser; let page; let context;
  const steps = []; const errors = []; const orderRequests = []; const consoleMessages = [];
  const record = () => writeFile(path.join(evidence, 'workflow.json'), JSON.stringify({ steps, pageErrorCount: errors.length, orderRequests }, null, 2));
  const step = async (name, work) => {
    const started = Date.now();
    try { await work(); steps.push({ name, status: 'PASS', durationMs: Date.now() - started }); }
    catch (error) {
      steps.push({ name, status: 'FAIL', errorCategory: error.constructor.name });
      await page?.screenshot({ path: path.join(evidence, 'failed-step.png'), fullPage: true }).catch(() => {});
      throw error;
    } finally { await record(); }
  };
  t.after(async () => {
    if (context) await context.tracing.stop({ path: path.join(evidence, 'trace.zip') }).catch(() => {});
    await browser?.close();
    await f?.close();
  });
  await step('start isolated applications with the real Orders module and PostgreSQL runtime role', async () => {
    f = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true });
  });
  let pair; let accessUntil = 0;
  const api = async (route, method = 'GET', body) => {
    if (!pair) {
      const response = await fetch(f.api + '/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.user.email, password: f.password }) });
      assert.equal(response.status, 200); pair = await response.json(); accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000;
    }
    if (Date.now() >= accessUntil - 15000) {
      const response = await fetch(f.api + '/admin/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: pair.refreshToken }) });
      assert.equal(response.status, 200); pair = await response.json(); accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000;
    }
    const response = await fetch(f.api + route, { method, headers: { authorization: `Bearer ${pair.accessToken}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.ok(response.ok, `${method} ${route}: ${response.status}`);
    return response.json();
  };
  const carts = f.app.get(CartService);
  const checkout = f.app.get(CheckoutService);
  const inventory = new InventoryService(f.prisma);
  const pickup = { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Snapshot recipient', phone: '+919876543210', email: 'snapshot@example.test' } };
  const input = {
    categoryId: f.category.id, name: 'Historical order ring', slug: 'historical-order-ring', description: 'Disposable staff Orders fixture',
    metalCategory: 'SILVER', fulfilmentType: 'READY_TO_SHIP', status: 'ACTIVE',
    initialVariant: { sku: 'HISTORICAL-SKU', netMetalWeight: '2.5', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1234.50' } },
    makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
  };
  let tracked; let made; let target; let expired;
  const place = async (lines, service = checkout) => {
    const guest = await carts.createGuestCart();
    for (const [variantId, quantity] of lines) await carts.addItem(guest.guestToken, variantId, quantity);
    const preview = await service.preview(guest.guestToken, pickup);
    const result = await service.confirm(guest.guestToken, randomUUID(), { ...pickup, priceAcknowledgementToken: preview.priceAcknowledgement.token });
    assert.ok(!('code' in result), 'Fixture checkout must succeed');
    return result;
  };
  await step('create 22 real unpaid orders through existing checkout, including mixed and expired snapshots', async () => {
    tracked = await api('/admin/catalogue/products', 'POST', input);
    made = await api('/admin/catalogue/products', 'POST', { ...input, name: 'Made-to-order piece', slug: 'orders-made-piece', fulfilmentType: 'MADE_TO_ORDER', initialVariant: { ...input.initialVariant, sku: 'MADE-SKU', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '432.10' } } });
    await inventory.stockIn(tracked.variants[0].id, 10);
    await f.prisma.$transaction(async tx => {
      const option = await tx.productOption.create({ data: { productId: tracked.id, name: 'Size', values: { create: { value: '12' } } }, include: { values: true } });
      await tx.variantOptionSelection.create({ data: { productId: tracked.id, variantId: tracked.variants[0].id, optionId: option.id, optionValueId: option.values[0].id } });
    });
    const fast = new CheckoutService(f.prisma, carts, f.app.get(PricingService), inventory, f.app.get(CheckoutPriceAcknowledgementService), new ConfigService({ CHECKOUT_RESERVATION_TTL_MINUTES: 0.02 }));
    expired = await place([[tracked.variants[0].id, 1]], fast);
    target = await place([[tracked.variants[0].id, 2], [made.variants[0].id, 1]]);
    for (let index = 0; index < 20; index++) await place([[made.variants[0].id, 1]]);
    await f.prisma.$queryRaw(Prisma.sql`SELECT pg_sleep_until(${expired.expiresAt}::timestamptz)::text`);
    await f.app.get(OrderExpiryService).expireEligibleOrders(100, 2);
    await api(`/admin/catalogue/products/${tracked.id}`, 'PATCH', { name: 'Current renamed product' });
    await api(`/admin/catalogue/products/${tracked.id}/variants/${tracked.variants[0].id}`, 'PATCH', { sku: 'CURRENT-SKU' });
    await api(`/admin/pricing/products/${tracked.id}/variants/${tracked.variants[0].id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '9999.99' });
    const detail = await api(`/admin/orders/${target.orderId}`);
    assert.ok(detail.items.some(item => item.productName === 'Historical order ring' && item.sku === 'HISTORICAL-SKU' && item.unitPrice === '1234.50'), 'Order read must retain original snapshots');
    assert.equal(detail.orderStatus, 'AWAITING_PAYMENT'); assert.equal(detail.paymentStatus, 'UNPAID');
  });
  const stateDigest = async () => {
    const tables = [f.prisma.order, f.prisma.orderItem, f.prisma.cart, f.prisma.cartItem, f.prisma.checkoutPriceAcknowledgement, f.prisma.inventory, f.prisma.inventoryReservation, f.prisma.inventoryMovement];
    const rows = [];
    for (const table of tables) rows.push(await table.findMany({ orderBy: { id: 'asc' } }));
    return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  };
  const before = await stateDigest();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 960 }, timezoneId: 'Asia/Kolkata' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: f.admin });
  await context.tracing.start({ screenshots: true, snapshots: true });
  page = await context.newPage(); page.setDefaultTimeout(60000);
  page.on('pageerror', error => errors.push(error.name));
  page.on('console', message => consoleMessages.push(message.text()));
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/backend/admin/orders')) orderRequests.push({ method: req.method(), path: url.pathname });
  });
  const ordersResponse = predicate => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/backend/admin/orders' && response.request().method() === 'GET' && predicate(url.searchParams);
  });
  const visibleText = value => page.getByText(value, { exact: true }).filter({ visible: true });
  const apply = async predicate => { const response = ordersResponse(predicate); await page.getByRole('button', { name: 'Apply filters', exact: true }).click(); assert.equal((await response).status(), 200); };
  const clear = async () => { const response = ordersResponse(params => !params.has('orderId') && !params.has('orderStatus')); await page.getByRole('button', { name: 'Clear filters', exact: true }).click(); await response; };
  await step('staff login and Orders loading use the live session proxy', async () => {
    await page.goto(f.admin + '/login', { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.getByLabel('Email address').filter({ visible: true }).fill(f.user.email); await page.getByLabel('Password').filter({ visible: true }).fill(f.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Your publishing workflow', exact: true }).waitFor();
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    await page.route(url => url.pathname === '/api/backend/admin/orders', async route => { await pending; await route.continue(); }, { times: 1 });
    await page.getByRole('link', { name: 'Orders', exact: true }).click();
    await visibleText('Loading orders…').waitFor(); release();
    await visibleText('22 orders · Page 1').waitFor();
    assert.equal(await page.locator('.orders-table:visible tbody tr').count(), 20);
    await page.screenshot({ path: path.join(evidence, 'orders-overview.png'), fullPage: true });
  });
  await step('server-backed pagination preserves Backend ordering', async () => {
    const response = ordersResponse(params => params.get('page') === '2');
    await page.getByRole('button', { name: 'Next', exact: true }).click(); await response;
    await visibleText('22 orders · Page 2').waitFor();
    assert.equal(await page.locator('.orders-table:visible tbody tr').count(), 2);
    const expected = await api('/admin/orders?page=2&limit=20');
    const actual = await page.locator('.orders-table:visible .order-reference a').allTextContents();
    assert.deepEqual(actual, expected.items.map(item => item.orderId));
  });
  await step('explicit reference, status and local date filters produce the actual matching order', async () => {
    const toLocal = value => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(value)).replace(' ', 'T');
    const reads = orderRequests.length;
    await page.getByLabel('Exact order reference', { exact: true }).filter({ visible: true }).fill(target.orderId);
    await page.locator('select[name="orderStatus"]:visible').selectOption('AWAITING_PAYMENT');
    await page.getByLabel('Created from (inclusive)', { exact: true }).filter({ visible: true }).fill(toLocal(Date.parse(target.createdAt) - 60000));
    await page.getByLabel('Created to (exclusive)', { exact: true }).filter({ visible: true }).fill(toLocal(Date.parse(target.createdAt) + 60000));
    assert.equal(orderRequests.length, reads, 'Editing filters must not submit them');
    await apply(params => params.get('orderId') === target.orderId && params.get('page') === '1' && params.has('createdFrom') && params.has('createdTo'));
    await visibleText('1 orders · Page 1').waitFor();
    await page.getByRole('link', { name: target.orderId, exact: true }).waitFor();
    await page.getByRole('button', { name: `Copy order reference ${target.orderId}`, exact: true }).click();
    await visibleText('Order reference copied.').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), target.orderId);
  });
  await step('overview-to-detail navigation displays original mixed-order snapshots and reservations', async () => {
    const response = page.waitForResponse(value => new URL(value.url()).pathname === `/api/backend/admin/orders/${target.orderId}`);
    await page.getByRole('link', { name: target.orderId, exact: true }).click();
    const result = await response; assert.equal(result.status(), 200); assert.equal(result.headers()['cache-control'], 'no-store');
    const body = await result.json();
    assert.ok(!/"(?:id|internalId|cartId|customerId|productId|variantId|orderItemId|inventoryId|tokenHash|idempotencyKey|priceAcknowledgement)"/.test(JSON.stringify(body)), 'Order response must omit private identifiers and credentials');
    await page.getByRole('heading', { name: 'Historical order ring', exact: true }).waitFor();
    assert.equal(await page.locator('nav[aria-label="Administration"] a[aria-current="page"]:visible').textContent(), 'Orders');
    assert.ok((await page.locator('main:visible').innerText()).includes('HISTORICAL-SKU'));
    await visibleText('Size: 12').waitFor();
    const displayed = await page.locator('main:visible').innerText();
    assert.ok(displayed.includes('INR 1234.50'));
    assert.ok([target.contact.recipientName, target.contact.phone, target.contact.email, `INR ${target.total}`].every(value => displayed.includes(value)), 'Actual contact and total snapshots must be displayed');
    assert.ok(!displayed.includes('Current renamed product'));
    await visibleText('Stock reservation not required for this made-to-order item.').waitFor();
    assert.equal(await page.getByRole('img', { name: 'Historical product image unavailable', exact: true }).count(), 2);
    assert.equal(await page.locator('.order-item img').count(), 0);
    assert.equal(await page.getByRole('button', { name: /confirm order|mark.*paid|cancel order|dispatch|fulfil|refund|mark.*complete/i }).count(), 0);
    await page.screenshot({ path: path.join(evidence, 'order-detail.png'), fullPage: true });
  });
  await step('refresh and mobile direct navigation retain historical detail without horizontal page overflow', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Historical order ring', exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.screenshot({ path: path.join(evidence, 'order-detail-mobile.png'), fullPage: true });
    await page.getByRole('link', { name: 'Back to orders', exact: true }).click();
    await visibleText('22 orders · Page 1').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.screenshot({ path: path.join(evidence, 'orders-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await step('empty results, expired status and expired reservation details come from actual API responses', async () => {
    await page.getByLabel('Exact order reference', { exact: true }).filter({ visible: true }).fill(randomUUID());
    await apply(params => params.has('orderId'));
    await page.getByRole('heading', { name: 'No matching orders', exact: true }).waitFor();
    await clear();
    await page.locator('select[name="orderStatus"]:visible').selectOption('EXPIRED');
    await apply(params => params.get('orderStatus') === 'EXPIRED');
    await visibleText('1 orders · Page 1').waitFor();
    await page.getByRole('link', { name: expired.orderId, exact: true }).click();
    await page.getByRole('heading', { name: 'Historical order ring', exact: true }).waitFor();
    assert.ok((await page.locator('.order-item:visible .badge').innerText()).includes('Expired'));
    await page.screenshot({ path: path.join(evidence, 'expired-order.png'), fullPage: true });
  });
  await step('real missing-order response and transport failure recover through Retry', async () => {
    await page.goto(`${f.admin}/orders/${randomUUID()}`, { waitUntil: 'domcontentloaded' });
    await visibleText('This order was not found.').waitFor();
    await page.goto(`${f.admin}/orders/${target.orderId}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Historical order ring', exact: true }).waitFor();
    await page.route(`**/api/backend/admin/orders/${target.orderId}`, route => route.abort(), { times: 1 });
    await page.getByRole('button', { name: 'Refresh order', exact: true }).click();
    await page.getByRole('button', { name: 'Retry orders', exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Historical order ring', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Retry orders', exact: true }).click();
    await page.getByRole('heading', { name: 'Historical order ring', exact: true }).waitFor();
  });
  await step('proxy rejects every excluded order write and anonymous staff reads', async () => {
    const anonymous = await browser.newContext();
    try { assert.equal((await anonymous.request.get(f.admin + '/api/backend/admin/orders')).status(), 401); }
    finally { await anonymous.close(); }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await context.request.fetch(`${f.admin}/api/backend/admin/orders/${target.orderId}`, { method, headers: { origin: f.admin }, data: { status: 'CONFIRMED' } });
      assert.equal(response.status(), 404);
    }
    assert.equal((await context.request.post(`${f.admin}/api/backend/admin/orders/${target.orderId}/cancel`, { headers: { origin: f.admin }, data: {} })).status(), 404);
  });
  await step('live orders.read removal discards detail data and direct-route authorization blocks reads', async () => {
    const role = await f.prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const permission = await f.prisma.permission.findUniqueOrThrow({ where: { code: 'orders.read' } });
    const grant = { roleId: role.id, permissionId: permission.id };
    await f.prisma.rolePermission.delete({ where: { roleId_permissionId: grant } });
    try {
      await page.getByRole('button', { name: 'Refresh order', exact: true }).click();
      await visibleText('Access denied. Your account needs orders.read permission.').waitFor();
      assert.ok(!(await page.locator('body').textContent()).includes(pickup.contact.phone));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Access denied', exact: true }).waitFor();
      assert.equal(await page.getByRole('link', { name: 'Orders', exact: true }).count(), 0);
      const readCount = orderRequests.length;
      await page.goto(f.admin + '/orders', { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading', { name: 'Access denied', exact: true }).waitFor();
      assert.equal(orderRequests.length, readCount);
    } finally { await f.prisma.rolePermission.create({ data: grant }); }
    await page.goto(`${f.admin}/orders/${target.orderId}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Historical order ring', exact: true }).waitFor();
  });
  await step('revoked staff session clears private UI and redirects to sign-in', async () => {
    await f.prisma.authSession.updateMany({ where: { adminUserId: f.user.id }, data: { revokedAt: new Date() } });
    await page.getByRole('button', { name: 'Refresh order', exact: true }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
    await page.waitForURL('**/login');
    assert.ok(!(await page.locator('body').textContent()).includes(pickup.contact.phone));
    assert.equal((await context.request.get(f.admin + '/api/backend/admin/orders')).status(), 401);
  });
  await step('order reads leave all commercial, cart and inventory state unchanged and log no contact details', async () => {
    assert.equal(await stateDigest(), before, 'Order UI must not change order/cart/inventory state');
    assert.ok(orderRequests.every(request => request.method === 'GET'), 'UI may only read order resources');
    assert.equal(errors.length, 0, 'No browser runtime errors');
    assert.ok(consoleMessages.every(message => ![pickup.contact.recipientName, pickup.contact.phone, pickup.contact.email].some(value => message.includes(value))), 'Contact information must not be logged');
  });
  await context.tracing.stop({ path: path.join(evidence, 'trace.zip') });
});
