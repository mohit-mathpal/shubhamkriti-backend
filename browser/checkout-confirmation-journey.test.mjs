import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../dist/generated/prisma/client.js';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

test('integrated guest confirmation uses real Backend pricing, orders, reservations and durable same-request retry', { timeout: 1200000 }, async t => {
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  await mkdir(evidence, { recursive: true });
  let responseFailure;
  const submissions = []; const steps = []; const pageErrors = []; const consoleMessages = [];
  const f = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true, applications: ['storefront'], configureApp(app) {
    app.use((request, response, next) => {
      if (request.method !== 'POST' || request.url !== '/api/v1/checkout/confirm') return next();
      let text = ''; request.on('data', chunk => { text += chunk; });
      const failure = responseFailure; responseFailure = undefined;
      if (failure === 'before') {
        request.on('end', () => { submissions.push({ key: request.headers['idempotency-key'], body: text, status: 0 }); response.socket?.destroy(); });
        return; // Transport loss before the real controller/transaction runs.
      }
      const end = response.end;
      response.end = function(...args) {
        submissions.push({ key: request.headers['idempotency-key'], body: text, status: response.statusCode });
        if (failure === 'drop') { response.socket?.destroy(); return response; }
        if (failure === 'timeout') { const timer = setTimeout(() => { if (!response.destroyed) Reflect.apply(end, response, args); }, 12000); timer.unref(); return response; }
        return Reflect.apply(end, this, args);
      };
      next();
    });
  } });
  let context; let page; let firstToken; let firstOrder; let ready; let made; let both;
  const profile = path.join(f.directory, 'checkout-browser-profile');
  const record = () => writeFile(path.join(evidence, 'workflow.json'), JSON.stringify({ database: f.database, steps, pageErrorCount: pageErrors.length, backendConfirmationRequests: submissions.length }, null, 2));
  const step = async (name, run) => {
    const started = Date.now();
    try { await run(); steps.push({ name, status: 'PASS', elapsedMs: Date.now() - started }); }
    catch (error) { steps.push({ name, status: 'FAIL', category: error.constructor.name }); await page?.screenshot({ path: path.join(evidence, 'failed-step.png'), fullPage: true }).catch(() => {}); throw error; }
    finally { await record(); }
  };
  t.after(async () => { await context?.close(); await f.close(); });
  const launch = async () => {
    context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1440, height: 960 } });
    page = context.pages()[0]; page.setDefaultTimeout(60000);
    page.on('pageerror', error => pageErrors.push(error.name));
    page.on('console', message => consoleMessages.push(message.text()));
  };
  let pair; let accessUntil = 0;
  const api = async (route, method = 'GET', body) => {
    if (!pair) { const login = await fetch(f.api + '/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.user.email, password: f.password }) }); assert.equal(login.status, 200); pair = await login.json(); accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000; }
    if (Date.now() >= accessUntil - 15000) { const response = await fetch(f.api + '/admin/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: pair.refreshToken }) }); assert.equal(response.status, 200); pair = await response.json(); accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000; }
    const response = await fetch(f.api + route, { method, headers: { authorization: `Bearer ${pair.accessToken}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.ok(response.ok, `${method} ${route}: ${response.status}`); return response.json();
  };
  const fixture = (name, type, price) => api('/admin/catalogue/products', 'POST', { categoryId: f.category.id, jewelleryGroupIds: [f.jewelleryGroup.id], name, slug: name.toLowerCase().replaceAll(' ', '-'), description: 'Disposable confirmation fixture', metalCategory: 'SILVER', fulfilmentType: type, status: 'ACTIVE', initialVariant: { sku: name.toUpperCase().replaceAll(' ', '-'), netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: price } }, makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' } });
  const post = (route, data) => context.request.post(f.store + route, { headers: { origin: f.store }, data });
  const loadReview = async (product = ready, reviewStatus = 'Validation passed.') => {
    await page.goto(f.store + `/products/${product.slug}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add to bag', exact: true }).click();
    await page.getByRole('link', { name: 'View bag', exact: true }).click();
    await page.getByRole('link', { name: 'Proceed to checkout', exact: true }).click();
    await page.getByLabel('Recipient name', { exact: true }).fill('Confirmation Customer');
    await page.getByLabel('Phone with country code', { exact: true }).fill('+919876543210');
    await page.getByLabel('Email (optional)', { exact: true }).fill('confirmation@example.test');
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await page.getByText(reviewStatus, { exact: false }).filter({ visible: true }).waitFor();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).waitFor();
  };
  const success = async () => { await page.getByRole('heading', { name: 'Order received — awaiting payment', exact: true }).waitFor(); return (await (await context.request.get(f.store + '/api/checkout/attempt')).json()).confirmation; };
  const checkSecrets = async () => {
    const cookies = await context.cookies(f.store);
    const html = await page.content();
    const visibleStorage = await page.evaluate(() => JSON.stringify([document.cookie, Object.entries(localStorage), Object.entries(sessionStorage), location.href]));
    for (const cookie of cookies.filter(cookie => ['sk_guest_cart', 'sk_guest_checkout'].includes(cookie.name))) { assert.ok(cookie.httpOnly && cookie.sameSite === 'Strict'); assert.ok(!html.includes(cookie.value) && !visibleStorage.includes(cookie.value)); }
    assert.ok(!html.includes('priceAcknowledgementToken'));
  };
  await step('create isolated real catalogue and stock fixtures', async () => {
    ready = await fixture('Confirmation ring', 'READY_TO_SHIP', '1234.50'); made = await fixture('Made confirmation ring', 'MADE_TO_ORDER', '432.10'); both = await fixture('Both confirmation ring', 'BOTH', '777.00');
    const inventory = new InventoryService(f.prisma); await inventory.stockIn(ready.variants[0].id, 30); await inventory.stockIn(both.variants[0].id, 4);
    await launch();
  });
  await step('product to bag to authoritative final review creates no order and exposes pickup only', async () => {
    // A supplied, unknown handle must never become the owner of a new context.
    await context.addCookies([{ name: 'sk_guest_checkout', value: 'f'.repeat(64), url: f.store, sameSite: 'Strict' }]);
    await loadReview();
    const issued = (await context.cookies()).find(cookie => cookie.name === 'sk_guest_checkout');
    assert.ok(issued.httpOnly && issued.value !== 'f'.repeat(64));
    assert.equal(await f.prisma.order.count(), 0); assert.equal(await f.prisma.inventoryReservation.count(), 0);
    assert.deepEqual(await page.locator('select[aria-label="Fulfilment method"]:visible option').allTextContents(), ['Showroom pickup']);
  });
  await step('explicit double click creates exactly one unpaid order and one reservation', async () => {
    firstToken = (await context.cookies()).find(cookie => cookie.name === 'sk_guest_cart').value;
    await page.evaluate(() => { const button = [...document.querySelectorAll('button')].find(button => button.textContent === 'Confirm order'); button.click(); button.click(); });
    firstOrder = await success(); assert.equal(await f.prisma.order.count(), 1);
    assert.equal(firstOrder.orderStatus, 'AWAITING_PAYMENT'); assert.equal(firstOrder.paymentStatus, 'UNPAID');
    assert.equal(firstOrder.total, '1234.50'); assert.ok(firstOrder.reservationExpiresAt);
    const stock = await f.prisma.inventory.findUniqueOrThrow({ where: { variantId: ready.variants[0].id } });
    assert.equal(stock.quantityOnHand, 30); assert.equal(stock.quantityReserved, 1);
    const admin = await api(`/admin/orders/${firstOrder.orderId}`); assert.equal(admin.total, firstOrder.total); assert.equal(admin.items[0].unitPrice, '1234.50');
    await page.getByText(firstOrder.orderId, { exact: true }).filter({ visible: true }).waitFor(); await checkSecrets();
    const fixed = await fetch(f.store + '/api/checkout/attempt', { headers: { cookie: `sk_guest_checkout=${'f'.repeat(64)}` } });
    assert.equal(await fixed.json(), null);
    await page.screenshot({ path: path.join(evidence, 'confirmation-desktop.png'), fullPage: true });
  });
  await step('confirmation refresh and browser restart retain the received response', async () => {
    const response = await page.reload(); assert.match(response.headers()['cache-control'], /no-store/); assert.match(response.headers()['x-robots-tag'], /noindex/);
    assert.equal((await success()).orderId, firstOrder.orderId);
    await context.close(); await launch(); await page.goto(f.store + '/checkout'); assert.equal((await success()).orderId, firstOrder.orderId);
  });
  await step('new bag preserves the previous credential and Backend receipt ownership', async () => {
    await loadReview();
    assert.ok((await context.cookies()).find(cookie => cookie.name === 'sk_guest_cart').value !== firstToken);
    assert.equal((await fetch(f.api + `/orders/${firstOrder.orderId}`, { headers: { 'x-cart-token': firstToken } })).status, 200);
    assert.equal((await fetch(f.api + `/orders/${firstOrder.orderId}`)).status, 404);
    assert.equal((await fetch(f.api + `/orders/${firstOrder.orderId}`, { headers: { 'x-cart-token': 'A'.repeat(43) } })).status, 404);
  });
  await step('Backend commit followed by lost response retries the exact key and request after refresh', async () => {
    responseFailure = 'drop'; const before = await f.prisma.order.count();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click();
    await page.getByRole('button', { name: 'Retry saved confirmation', exact: true }).waitFor();
    await page.getByText('The order outcome is uncertain.', { exact: false }).filter({ visible: true }).waitFor();
    assert.equal(await f.prisma.order.count(), before + 1);
    const original = submissions.at(-1);
    await api(`/admin/pricing/products/${ready.id}/variants/${ready.variants[0].id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '1300.00' });
    const recoveryStarted = Promise.withResolvers();
    const releaseRecovery = Promise.withResolvers();
    const holdRecovery = async route => {
      recoveryStarted.resolve();
      await releaseRecovery.promise;
      await route.continue();
    };
    await page.route('**/api/checkout/attempt', holdRecovery, { times: 1 });
    try {
      await page.reload();
      await recoveryStarted.promise;
      const recipient = page.getByLabel('Recipient name', { exact: true });
      await recipient.fill('Edited while restoring');
      assert.ok(await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).isDisabled());
      releaseRecovery.resolve();
      await page.getByText('Your edited recipient details are still in the form.', { exact: false }).waitFor();
      assert.equal(await recipient.inputValue(), 'Edited while restoring');
      await page.getByRole('button', { name: 'Retry saved confirmation', exact: true }).waitFor();
    } finally {
      releaseRecovery.resolve();
      await page.unroute('**/api/checkout/attempt', holdRecovery);
    }
    await page.getByRole('button', { name: 'Retry saved confirmation', exact: true }).click(); const recovered = await success();
    assert.equal(recovered.total, '1234.50', 'Committed replay retains the historical price despite a later pricing change');
    assert.ok(submissions.at(-1).key === original.key && submissions.at(-1).body === original.body);
    assert.equal(recovered.contact.recipientName, 'Confirmation Customer');
    assert.equal(await f.prisma.order.count(), before + 1);
  });
  await step('timeout after commit and browser refresh/restart recover without duplication', async () => {
    await loadReview(); responseFailure = 'timeout'; const before = await f.prisma.order.count();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click();
    const deadline = Date.now() + 30000;
    while (await f.prisma.order.count() === before) { assert.ok(Date.now() < deadline); await new Promise(done => setTimeout(done, 100)); }
    await page.reload(); await page.getByRole('button', { name: 'Retry saved confirmation', exact: true }).waitFor();
    const original = submissions.at(-1);
    await context.close(); await launch(); await page.goto(f.store + '/checkout');
    await page.getByRole('button', { name: 'Retry saved confirmation', exact: true }).click(); await success();
    assert.ok(submissions.at(-1).key === original.key && submissions.at(-1).body === original.body);
    assert.equal(await f.prisma.order.count(), before + 1);
  });
  await step('an uncommitted uncertain request retries unchanged, then requires explicit approval when prices change', async () => {
    await loadReview(); responseFailure = 'before'; const before = await f.prisma.order.count();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click();
    await page.getByText('The order outcome is uncertain.', { exact: false }).filter({ visible: true }).waitFor();
    assert.equal(await f.prisma.order.count(), before); const original = submissions.at(-1);
    await api(`/admin/pricing/products/${ready.id}/variants/${ready.variants[0].id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '1400.00' });
    await page.getByRole('button', { name: 'Retry saved confirmation', exact: true }).click();
    await page.getByRole('button', { name: 'Accept updated prices and confirm order', exact: true }).waitFor();
    assert.ok(submissions.at(-1).key === original.key && submissions.at(-1).body === original.body);
    assert.equal(await f.prisma.order.count(), before);
    await page.getByRole('button', { name: 'Accept updated prices and confirm order', exact: true }).click();
    const order = await success(); assert.equal(order.total, '1400.00');
    assert.ok(submissions.at(-1).key !== original.key); assert.equal(await f.prisma.order.count(), before + 1);
  });
  await step('PRICE_CHANGED returns current pricing and requires explicit new-key approval', async () => {
    await loadReview(); const before = await f.prisma.order.count(); const requestCount = submissions.length;
    await api(`/admin/pricing/products/${ready.id}/variants/${ready.variants[0].id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '1500.00' });
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click();
    await page.getByText('Prices have changed since your last review.', { exact: false }).filter({ visible: true }).waitFor();
    await page.getByRole('button', { name: 'Accept updated prices and confirm order', exact: true }).waitFor();
    assert.equal(await f.prisma.order.count(), before); assert.equal(submissions.length, requestCount + 1);
    const previous = submissions.at(-1);
    await page.getByRole('button', { name: 'Accept updated prices and confirm order', exact: true }).click();
    const order = await success(); assert.equal(order.total, '1500.00');
    assert.ok(submissions.at(-1).key !== previous.key);
    assert.ok(JSON.parse(submissions.at(-1).body).priceAcknowledgementToken !== JSON.parse(previous.body).priceAcknowledgementToken);
  });
  await step('stock loss after preview leaves no partial order and never reduces quantity', async () => {
    await loadReview(); const before = await f.prisma.order.count();
    const stock = await f.prisma.inventory.findUniqueOrThrow({ where: { variantId: ready.variants[0].id } });
    await api(`/admin/inventory/variants/${ready.variants[0].id}/adjustments`, 'POST', { operation: 'DEDUCT', quantity: stock.quantityOnHand - stock.quantityReserved, reason: 'Disposable checkout shortage' });
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click();
    await page.getByText('A piece no longer has the requested stock.', { exact: false }).filter({ visible: true }).waitFor();
    assert.equal(await f.prisma.order.count(), before);
    const bag = await (await context.request.get(f.store + '/api/cart')).json(); assert.equal(bag.items[0].quantity, 1);
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await page.getByText('Only 0 currently available.', { exact: false }).filter({ visible: true }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Confirm order', exact: true }).isDisabled());
    await new InventoryService(f.prisma).stockIn(ready.variants[0].id, 30);
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click(); await success();
  });
  await step('MADE_TO_ORDER creates no ready-stock reservation and mobile confirmation stays within viewport', async () => {
    await loadReview(made); const before = await f.prisma.inventoryReservation.count();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click(); const order = await success();
    assert.equal(order.reservationExpiresAt, null); assert.equal(await f.prisma.inventoryReservation.count(), before);
    await page.setViewportSize({ width: 390, height: 844 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(evidence, 'confirmation-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 960 });
  });
  await step('BOTH remains stock tracked without automatic made-to-order fallback', async () => {
    await loadReview(both);
    await page.getByRole('button', { name: 'Confirm order', exact: true }).click(); const order = await success();
    assert.equal(order.items[0].fulfilmentType, 'BOTH'); assert.ok(order.reservationExpiresAt);
  });
  await step('concurrent duplicate gateway submissions and changed request cannot produce a second order', async () => {
    await loadReview();
    const preview = await (await post('/api/checkout/preview', { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Concurrent test', phone: '+919876543210' } })).json();
    const request = { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: preview.contact.recipientName, phone: preview.contact.phone }, priceAcknowledgementToken: preview.priceAcknowledgement.token };
    const key = randomUUID(); const prepared = await (await post('/api/checkout/attempt', { idempotencyKey: key, request })).json(); const before = await f.prisma.order.count();
    const responses = await Promise.all(Array.from({ length: 3 }, () => post('/api/checkout/confirm', { attemptId: prepared.attemptId })));
    assert.ok(responses.every(response => response.status() === 200));
    const values = await Promise.all(responses.map(response => response.json())); assert.equal(new Set(values.map(value => value.confirmation.orderId)).size, 1);
    assert.equal(await f.prisma.order.count(), before + 1);
    const changed = await post('/api/checkout/attempt', { idempotencyKey: key, request: { ...request, contact: { ...request.contact, recipientName: 'Changed' } } }); assert.equal(changed.status(), 409);
  });
  await step('two browser tabs cannot submit a different reviewed request or create duplicate orders', async () => {
    await page.goto(f.store + '/cart'); await context.request.get(f.store + '/api/cart');
    await loadReview();
    const other = await context.newPage(); other.setDefaultTimeout(60000);
    await other.goto(f.store + '/checkout');
    await other.getByLabel('Recipient name', { exact: true }).fill('Other tab recipient');
    await other.getByLabel('Phone with country code', { exact: true }).fill('+919876543210');
    await other.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await other.getByRole('button', { name: 'Confirm order', exact: true }).waitFor();
    // The first tab now reviews the last authoritative preview. The other tab
    // still displays its older, materially different request and acknowledgement.
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm order', exact: true }).waitFor();
    const before = await f.prisma.order.count(); const count = submissions.length;
    const click = target => target.evaluate(() => [...document.querySelectorAll('button')].find(button => button.textContent === 'Confirm order').click());
    await Promise.all([click(page), click(other)]); await success();
    assert.equal(await f.prisma.order.count(), before + 1); assert.equal(submissions.length, count + 1);
    assert.equal(JSON.parse(submissions.at(-1).body).contact.recipientName, 'Confirmation Customer');
    await other.close(); await page.bringToFront();
  });
  await step('expired acknowledgement, invalid credential and expired cart never create an order', async () => {
    await page.goto(f.store + '/cart'); await context.request.get(f.store + '/api/cart');
    f.app.get(ConfigService).set('CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES', 0.01);
    await loadReview(ready, 'This price review has expired.');
    assert.ok(await page.getByRole('button', { name: 'Confirm order', exact: true }).isDisabled());
    const before = await f.prisma.order.count();
    f.app.get(ConfigService).set('CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES', 0.1);
    const preview = await (await post('/api/checkout/preview', { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Expiry test', phone: '+919876543210' } })).json();
    const request = { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: preview.contact.recipientName, phone: preview.contact.phone }, priceAcknowledgementToken: preview.priceAcknowledgement.token };
    const prepared = await post('/api/checkout/attempt', { idempotencyKey: randomUUID(), request }); assert.equal(prepared.status(), 200);
    const attempt = await prepared.json();
    await new Promise(done => setTimeout(done, Math.max(0, Date.parse(preview.priceAcknowledgement.expiresAt) - Date.now() + 100)));
    const expiredAck = await post('/api/checkout/confirm', { attemptId: attempt.attemptId }); assert.equal(expiredAck.status(), 409); assert.equal((await expiredAck.json()).code, 'INVALID_PRICE_ACKNOWLEDGEMENT');
    assert.equal(await f.prisma.order.count(), before);
    f.app.get(ConfigService).set('CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES', 15);
    const current = await (await context.request.get(f.store + '/api/cart')).json();
    await f.prisma.$executeRaw(Prisma.sql`UPDATE "Cart" SET "createdAt"=CURRENT_TIMESTAMP - interval '2 days', "expiresAt"=CURRENT_TIMESTAMP - interval '1 day' WHERE "publicId"=${current.cartId}::uuid`);
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await page.getByText('Your bag is missing or expired.', { exact: false }).filter({ visible: true }).waitFor();
    assert.equal(await f.prisma.order.count(), before);
    const invalid = await fetch(f.api + '/checkout/preview', { method: 'POST', headers: { 'content-type': 'application/json', 'x-cart-token': 'A'.repeat(43) }, body: JSON.stringify({ fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Invalid test', phone: '+919876543210' } }) }); assert.equal(invalid.status, 404);
  });
  await step('no new credentials or contact values in console and no runtime page errors', async () => {
    await checkSecrets(); assert.equal(pageErrors.length, 0);
    const text = consoleMessages.join('\n'); assert.ok(!text.includes(firstToken) && !text.includes('confirmation@example.test') && !text.includes('+919876543210'));
  });
});
