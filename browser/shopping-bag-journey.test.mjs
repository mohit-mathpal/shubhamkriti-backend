import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

test('customer shopping bag and validated checkout preview on disposable PostgreSQL', { timeout: 900000 }, async t => {
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  assert.ok(evidence, 'An isolated browser evidence directory is required');
  await mkdir(evidence, { recursive: true });
  const profile = await mkdtemp(path.join(tmpdir(), 'milestone6c-profile-'));
  let f; let context; let page;
  const steps = []; const errors = []; const requestFields = [];
  t.after(async () => {
    await context?.close();
    await f?.close();
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(tmpdir()));
    assert.ok(path.basename(profile).startsWith('milestone6c-profile-'));
    await rm(profile, { recursive: true, force: true });
  });
  const record = () => writeFile(path.join(evidence, 'workflow.json'), JSON.stringify({ steps, errors, requestFields }, null, 2));
  const step = async (name, work) => {
    const started = Date.now();
    try { await work(); steps.push({ name, status: 'PASS', elapsedMs: Date.now() - started }); }
    catch (error) {
      steps.push({ name, status: 'FAIL', message: error.message });
      await page?.screenshot({ path: path.join(evidence, 'failed-step.png'), fullPage: true }).catch(() => {});
      throw error;
    } finally { await record(); }
  };
  await step('start isolated Backend, Admin and Storefront with disposable PostgreSQL', async () => {
    f = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true });
  });
  const stock = new InventoryService(f.prisma);
  let pair; let accessUntil = 0;
  async function api(route, method = 'GET', body) {
    if (!pair) {
      const login = await fetch(f.api + '/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.user.email, password: f.password }) });
      assert.equal(login.status, 200); pair = await login.json(); accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000;
    }
    if (Date.now() > accessUntil - 15000) {
      const refresh = await fetch(f.api + '/admin/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refreshToken: pair.refreshToken }) });
      assert.equal(refresh.status, 200); pair = await refresh.json(); accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000;
    }
    const response = await fetch(f.api + route, { method, headers: { authorization: `Bearer ${pair.accessToken}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.ok(response.ok, `${method} ${route} returned ${response.status}`);
    return response.json();
  }
  const input = { categoryId: f.category.id, jewelleryGroupIds: [f.jewelleryGroup.id], name: 'Journey ring', slug: 'journey-ring', description: 'Disposable shopping acceptance', metalCategory: 'SILVER', fulfilmentType: 'READY_TO_SHIP', status: 'ACTIVE', initialVariant: { sku: 'JOURNEY-A', netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000' } }, makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' } };
  const product = await api('/admin/catalogue/products', 'POST', input);
  const variant = await api(`/admin/catalogue/products/${product.id}/variants`, 'POST', { ...input.initialVariant, sku: 'JOURNEY-B', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '2000' } });
  await stock.stockIn(product.variants[0].id, 5); await stock.stockIn(variant.id, 6);
  const launch = async () => {
    context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, viewport: { width: 1440, height: 960 } });
    page = context.pages()[0] ?? await context.newPage();
    observe(page);
  };
  function observe(target) {
    target.setDefaultTimeout(60000);
    target.on('pageerror', error => errors.push(error.message));
    target.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (['POST', 'PATCH'].includes(request.method()) && (pathname.startsWith('/api/cart') || pathname.startsWith('/api/checkout'))) {
        const data = request.postDataJSON();
        const fields = Object.keys(data ?? {});
        assert.ok(!fields.some(field => ['unitPrice', 'price', 'subtotal', 'total', 'guestToken'].includes(field)));
        requestFields.push({ method: request.method(), path: pathname, fields });
      }
    });
  }
  const ready = target => target.waitForFunction(() => {
    const button = document.querySelector('.product-add button');
    return button && !button.disabled;
  });
  const openVariant = async (target = page) => {
    await target.goto(`${f.store}/products/${product.slug}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await ready(target);
    await target.getByLabel('Choose a variant').selectOption(variant.id);
    await ready(target);
  };
  const bag = async () => {
    await page.goto(`${f.store}/cart`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => !document.querySelector('[aria-label="Loading bag count"]'));
    await page.waitForFunction(() => ![...document.querySelectorAll('[role="status"]')].some(node => node.textContent === 'Checking your bag…'));
  };
  const quantity = expected => page.getByRole('group', { name: /^Quantity for / }).getByText(String(expected), { exact: true }).waitFor();
  const subtotal = expected => page.getByRole('complementary', { name: 'Order summary' }).getByText(expected, { exact: true }).waitFor();
  const refreshBag = async () => {
    await page.getByRole('button', { name: 'Refresh prices and availability', exact: true }).click();
    await page.waitForFunction(() => ![...document.querySelectorAll('button')].find(button => button.textContent === 'Refresh prices and availability')?.disabled);
  };
  const fillContact = async () => {
    await page.getByLabel('Recipient name', { exact: true }).fill('Test Customer');
    await page.getByLabel('Phone with country code', { exact: true }).fill('+919876543210');
  };
  const validate = async () => {
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
    await page.getByRole('button', { name: 'Validate checkout preview', exact: true }).waitFor();
  };

  await launch();
  await step('catalogue and untouched bag do not create guest carts', async () => {
    await openVariant();
    assert.equal(await f.prisma.cart.count(), 0);
    assert.ok(await page.evaluate(() => !!navigator.locks));
  });
  await step('selected variant adds to bag with private cookie and authoritative prices', async () => {
    await page.getByRole('button', { name: 'Add to bag', exact: true }).click();
    await page.getByRole('link', { name: 'View bag', exact: true }).waitFor();
    await page.getByRole('link', { name: 'View bag', exact: true }).click();
    await quantity(1); await subtotal('₹2,000.00');
    const line = page.getByRole('article', { name: 'Journey ring' });
    await line.getByText('JOURNEY-B', { exact: true }).waitFor();
    await line.getByText('Silver', { exact: true }).waitFor();
    const cookies = await context.cookies(f.store);
    const identity = cookies.find(cookie => cookie.name === 'sk_guest_cart');
    assert.ok(identity?.httpOnly && identity.sameSite === 'Strict' && identity.expires > Date.now() / 1000);
    assert.ok(!(await page.content()).includes(identity.value));
    assert.ok(!(await page.evaluate(() => document.cookie)).includes('sk_guest_cart'));
    const storage = await page.evaluate(() => [Object.entries(localStorage), Object.entries(sessionStorage)]);
    assert.ok(!JSON.stringify(storage).includes(identity.value));
    const current = await (await context.request.get(f.store + '/api/cart')).json();
    assert.ok(Math.abs(identity.expires - Date.parse(current.expiresAt) / 1000) < 2);
    assert.equal(await f.prisma.inventoryReservation.count(), 0);
  });
  await step('quantity update and refresh retain requested quantity and Backend totals', async () => {
    await page.getByRole('button', { name: 'Increase quantity for Journey ring', exact: true }).click();
    await quantity(2); await subtotal('₹4,000.00');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await quantity(2); await subtotal('₹4,000.00');
    await page.getByLabel('2 items in bag', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(evidence, 'bag-desktop.png'), fullPage: true });
  });
  await step('closing and reopening the same browser profile restores the bag', async () => {
    await context.close(); await launch(); await bag();
    await quantity(2); await subtotal('₹4,000.00');
    assert.equal(await f.prisma.cart.count(), 1);
  });
  await step('simultaneous first additions in two tabs create one cart and merge the variant', async () => {
    const fresh = await context.browser().newContext();
    try {
      const one = await fresh.newPage(); const two = await fresh.newPage(); observe(one); observe(two);
      await Promise.all([openVariant(one), openVariant(two)]);
      await Promise.all([one.getByRole('button', { name: 'Add to bag', exact: true }).click(), two.getByRole('button', { name: 'Add to bag', exact: true }).click()]);
      await Promise.all([one.getByRole('link', { name: 'View bag', exact: true }).waitFor(), two.getByRole('link', { name: 'View bag', exact: true }).waitFor()]);
      await one.goto(f.store + '/cart'); await one.getByLabel('2 items in bag', { exact: true }).waitFor();
      await two.bringToFront(); await two.getByLabel('2 items in bag', { exact: true }).waitFor();
      assert.equal(await f.prisma.cart.count(), 2);
      const current = await (await fresh.request.get(f.store + '/api/cart')).json();
      assert.equal(current.items.length, 1); assert.equal(current.items[0].quantity, 2);
    } finally { await fresh.close(); }
    await page.bringToFront();
  });
  await step('price change is recalculated and announced on bag refresh', async () => {
    await api(`/admin/pricing/products/${product.id}/variants/${variant.id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '2500.00' });
    await refreshBag(); await subtotal('₹5,000.00');
    await page.getByText('Prices have changed.', { exact: false }).filter({ visible: true }).waitFor();
  });
  await step('Admin stock change produces shortage feedback without reducing quantity', async () => {
    await api(`/admin/inventory/variants/${variant.id}/adjustments`, 'POST', { operation: 'DEDUCT', quantity: 5, reason: 'Disposable count shortage' });
    await refreshBag(); await quantity(2);
    await page.getByText('Only 1 currently available.', { exact: false }).filter({ visible: true }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Proceed to checkout', exact: true }).isDisabled());
    assert.ok(await page.getByRole('button', { name: 'Increase quantity for Journey ring', exact: true }).isDisabled());
    await page.getByRole('button', { name: 'Decrease quantity for Journey ring', exact: true }).click();
    await quantity(1); await subtotal('₹2,500.00');
    await api(`/admin/inventory/variants/${variant.id}/adjustments`, 'POST', { operation: 'ADD', quantity: 5, reason: 'Disposable replacement stock' });
    await refreshBag();
    await page.getByRole('button', { name: 'Increase quantity for Journey ring', exact: true }).click();
    await quantity(2);
  });
  await step('pickup preview performs fresh pricing and availability validation', async () => {
    await page.getByRole('link', { name: 'Proceed to checkout', exact: true }).click();
    await fillContact(); await validate();
    await page.getByText('Validation passed.', { exact: false }).filter({ visible: true }).waitFor();
    assert.equal(await f.prisma.order.count(), 0);
    assert.equal(await f.prisma.inventoryReservation.count(), 0);
  });
  await step('stock loss during checkout blocks validation and return preserves the bag', async () => {
    await api(`/admin/inventory/variants/${variant.id}/adjustments`, 'POST', { operation: 'DEDUCT', quantity: 5, reason: 'Disposable checkout shortage' });
    await validate(); await page.getByText('Only 1 currently available.', { exact: false }).filter({ visible: true }).waitFor();
    await page.getByLabel('Phone with country code', { exact: true }).fill('invalid');
    await validate(); await page.getByText('Check your recipient name, phone with country code and optional email.', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await page.getByLabel('Recipient name', { exact: true }).inputValue(), 'Test Customer');
    await page.getByRole('link', { name: 'Return to bag', exact: true }).click();
    await quantity(2);
    await api(`/admin/inventory/variants/${variant.id}/adjustments`, 'POST', { operation: 'ADD', quantity: 5, reason: 'Disposable checkout replacement' });
    await refreshBag();
  });
  await step('approved pickup-only preview, stale-price invalidation and mobile layout', async () => {
    await page.getByRole('link', { name: 'Proceed to checkout', exact: true }).click();
    await fillContact();
    assert.deepEqual(await page.locator('select[aria-label="Fulfilment method"]:visible option').allTextContents(), ['Showroom pickup']);
    await validate(); await page.getByText('Validation passed.', { exact: false }).filter({ visible: true }).waitFor();
    await api(`/admin/pricing/products/${product.id}/variants/${variant.id}`, 'PUT', { pricingMode: 'FIXED', fixedSellingPrice: '2600.00' });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByText('Your bag or details changed.', { exact: false }).filter({ visible: true }).waitFor();
    await validate(); await page.getByText('Prices have changed since your last review.', { exact: false }).filter({ visible: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.screenshot({ path: path.join(evidence, 'checkout-mobile.png'), fullPage: true });
    await page.getByRole('link', { name: 'Return to bag', exact: true }).click();
    await quantity(2); await subtotal('₹5,200.00');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const checkout = page.getByRole('link', { name: 'Proceed to checkout', exact: true });
    assert.equal(await checkout.count(), 1);
    assert.ok(await checkout.evaluate(link => {
      const { top, bottom } = link.getBoundingClientRect();
      return top >= 0 && bottom <= window.innerHeight;
    }));
    await page.screenshot({ path: path.join(evidence, 'bag-mobile.png'), fullPage: true });
  });
  await step('API refresh failure retains the last confirmed bag', async () => {
    await page.route('**/api/cart', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'API_UNAVAILABLE', message: 'Temporary bag error' }) }));
    await refreshBag(); await page.getByText('Temporary bag error', { exact: true }).waitFor();
    await quantity(2); await subtotal('₹5,200.00');
    await page.unroute('**/api/cart');
    await page.getByRole('button', { name: 'Refresh bag', exact: true }).click();
    await page.getByRole('link', { name: 'Proceed to checkout', exact: true }).waitFor();
  });
  await step('lost additive response reconciles the committed bag and is not replayed', async () => {
    await page.setViewportSize({ width: 1440, height: 960 }); await openVariant();
    let additions = 0;
    await page.route('**/api/cart/items', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      additions++; await route.fetch(); await route.abort('failed');
    });
    await page.getByRole('button', { name: 'Add to bag', exact: true }).click();
    await page.getByText('We could not confirm the request.', { exact: false }).waitFor();
    await page.unroute('**/api/cart/items'); await bag(); await quantity(3);
    assert.equal(additions, 1);
  });
  await step('deactivated variant remains as a removable unavailable line', async () => {
    await api(`/admin/catalogue/products/${product.id}/variants/${variant.id}`, 'PATCH', { isActive: false });
    await refreshBag(); await page.getByRole('heading', { name: 'Unavailable piece', exact: true }).waitFor();
    assert.ok(!(await page.getByRole('article', { name: 'Unavailable piece' }).innerText()).includes('JOURNEY-B'));
    await page.getByRole('button', { name: 'Remove unavailable piece', exact: true }).click();
    await page.getByRole('heading', { name: 'Your bag is waiting.', exact: true }).waitFor();
    await page.getByLabel('0 items in bag', { exact: true }).waitFor();
  });
  await step('inspection-required made-to-order additions remain available in the bag', async () => {
    const made = await api('/admin/catalogue/products', 'POST', { ...input, name: 'Inspection made ring', slug: 'inspection-made-ring', metalCategory: 'GOLD_24K', fulfilmentType: 'MADE_TO_ORDER', initialVariant: { ...input.initialVariant, sku: 'JOURNEY-MADE', pricing: { pricingMode: 'DYNAMIC' } } });
    await page.goto(f.store + '/products/' + made.slug); await ready(page);
    await page.getByRole('button', { name: 'Add to bag', exact: true }).click();
    await page.getByRole('link', { name: 'View bag', exact: true }).click();
    await page.getByText('Price confirmation required.', { exact: false }).first().waitFor();
    await quantity(1);
    assert.ok(await page.getByRole('button', { name: 'Proceed to checkout', exact: true }).isDisabled());
    await page.goto(f.store + '/checkout'); await fillContact(); await validate();
    await page.getByText('Price confirmation required before checkout.', { exact: true }).waitFor();
    await bag(); await page.getByRole('button', { name: 'Move Inspection made ring to wishlist', exact: true }).click();
    await page.getByRole('heading', { name: 'Your bag is waiting.', exact: true }).waitFor();
    await page.getByText('Inspection made ring was moved to your wishlist.', { exact: true }).waitFor();
    await page.goto(f.store + '/wishlist');
    await page.getByRole('link', { name: 'Inspection made ring', exact: true }).waitFor();
  });
  await step('zero-stock BOTH has no automatic made-to-order cart fallback', async () => {
    const both = await api('/admin/catalogue/products', 'POST', { ...input, name: 'Both ring', slug: 'both-ring', fulfilmentType: 'BOTH', initialVariant: { ...input.initialVariant, sku: 'JOURNEY-BOTH' } });
    await page.goto(f.store + '/products/' + both.slug);
    await page.getByText('Ready stock is unavailable for online checkout.', { exact: false }).waitFor();
    assert.ok(await page.getByRole('button', { name: 'Add to bag', exact: true }).isDisabled());
    const response = await context.request.post(f.store + '/api/cart/items', { headers: { origin: f.store }, data: { variantId: both.variants[0].id, quantity: 1 } });
    assert.equal(response.status(), 409); assert.equal((await response.json()).code, 'INSUFFICIENT_STOCK');
  });
  await step('all shopping and preview operations leave physical stock and reservations intact', async () => {
    const balance = await stock.getBalance(variant.id);
    assert.equal(balance.quantityOnHand, 6); assert.equal(balance.quantityReserved, 0);
    assert.equal(await f.prisma.inventoryReservation.count(), 0);
    assert.equal(await f.prisma.order.count(), 0);
    assert.ok(!requestFields.some(request => request.path.includes('/confirm')));
    assert.equal(errors.length, 0, errors.join('\n'));
  });
});
