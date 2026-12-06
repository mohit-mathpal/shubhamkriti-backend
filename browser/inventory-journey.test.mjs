import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

test('inventory overview, staff adjustments and selected-variant availability on disposable PostgreSQL', { timeout: 900000 }, async t => {
  const f = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true });
  t.after(() => f.close());
  const evidence = process.env.BROWSER_EVIDENCE_DIR ?? path.resolve('../.tmp/inventory-slice/browser-evidence');
  await mkdir(evidence, { recursive: true });
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  await context.tracing.start({ screenshots: true, snapshots: true });
  t.after(async () => { try { await context.tracing.stop({ path: path.join(evidence, 'trace.zip') }); } finally { await browser.close(); } });
  const admin = await context.newPage(); const customer = await context.newPage();
  const errors = []; const steps = [];
  for (const page of [admin, customer]) page.on('pageerror', error => errors.push(error.message));
  const step = async (name, action) => {
    try { await action(); steps.push({ name, status: 'PASS' }); }
    catch (error) {
      steps.push({ name, status: 'FAIL', message: error.message });
      await admin.screenshot({ path: path.join(evidence, 'failed-step.png'), fullPage: true }).catch(() => {});
      await customer.screenshot({ path: path.join(evidence, 'customer-failed-step.png'), fullPage: true }).catch(() => {});
      // Timings/codes only; never serialize query parameters or authentication.
      await writeFile(path.join(evidence, 'transaction-diagnostics.json'), JSON.stringify(f.transactions.map(({ backendPid, startedAt, status, durationMs, errorCode }) => ({ backendPid, startedAt, status, durationMs, errorCode })), null, 2));
      throw error;
    }
    finally { await writeFile(path.join(evidence, 'workflow.json'), JSON.stringify({ steps, errors }, null, 2)); }
  };
  const stock = new InventoryService(f.prisma);
  const state = async () => ({ inventory: await f.prisma.inventory.findMany({ orderBy: { id: 'asc' } }), movements: await f.prisma.inventoryMovement.findMany({ orderBy: { id: 'asc' } }), reservations: await f.prisma.inventoryReservation.findMany({ orderBy: { id: 'asc' } }) });
  const login = await fetch(`${f.api}/admin/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.user.email, password: f.password }) });
  assert.equal(login.status, 200); const pair = await login.json();
  const api = async (route, method = 'GET', body) => {
    const response = await fetch(f.api + route, { method, headers: { authorization: `Bearer ${pair.accessToken}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    assert.ok(response.ok, `${method} ${route}: ${response.status}`); return response.json();
  };
  const variantInput = { sku: 'INV-BROWSER-A', netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000' } };
  const productInput = { categoryId: f.category.id, name: 'Inventory browser ring', slug: 'inventory-browser-ring', description: 'Inventory acceptance', metalCategory: 'SILVER', fulfilmentType: 'READY_TO_SHIP', status: 'ACTIVE', initialVariant: variantInput, makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' } };
  const product = await api('/admin/catalogue/products', 'POST', productInput);
  const firstId = product.variants[0].id;
  const second = await api(`/admin/catalogue/products/${product.id}/variants`, 'POST', { ...variantInput, sku: 'INV-BROWSER-B' });
  for (let i = 0; i < 19; i++) await api(`/admin/catalogue/products/${product.id}/variants`, 'POST', { ...variantInput, sku: `INV-BROWSER-C${String(i).padStart(2, '0')}` });
  const made = await api('/admin/catalogue/products', 'POST', { ...productInput, name: 'Made to order ring', slug: 'inventory-made-ring', fulfilmentType: 'MADE_TO_ORDER', initialVariant: { ...variantInput, sku: 'INV-MADE' } });
  await stock.stockIn(firstId, 5); await stock.createInventory(second.id);
  const reservation = await stock.reserve({ variantId: firstId, quantity: 2, referenceType: 'ACCEPTANCE', expiresAt: new Date(Date.now() + 600000) });
  const hydrated = async (page, selector, event) => page.waitForFunction(({ selector, event }) => {
    const element = document.querySelector(selector);
    return element && Object.keys(element).some(key => key.startsWith('__reactProps$') && typeof element[key]?.[event] === 'function');
  }, { selector, event }, { timeout: 60000 });
  const search = async value => {
    await admin.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await admin.locator('input[name=search]:visible').fill(value);
    const response = admin.waitForResponse(r => r.url().includes('/api/backend/admin/inventory?') && new URL(r.url()).searchParams.get('search') === value && r.request().method() === 'GET');
    await admin.getByRole('button', { name: 'Apply filters', exact: true }).click();
    const data = await (await response).json();
    if (!data.items.length) {
      await admin.getByRole('heading', { name: 'No matching variants', exact: true }).waitFor();
    } else {
      await admin.waitForFunction(skus => {
        const table = [...document.querySelectorAll('table')].find(t => t.caption?.textContent === 'Variant inventory balances' && t.checkVisibility());
        return table && JSON.stringify([...table.tBodies[0].rows].map(row => row.cells[1].textContent.trim())) === JSON.stringify(skus);
      }, data.items.map(item => item.variant.sku));
    }
  };
  const refresh = async () => {
    await customer.getByRole('button', { name: 'Refresh availability', exact: true }).click();
    await customer.getByLabel('Choose a variant').filter({ visible: true }).waitFor({ state: 'visible' });
    await customer.waitForFunction(() => !document.querySelector('.variant-field select')?.disabled);
  };

  await step('staff login and real paginated inventory', async () => {
    await admin.goto(`${f.admin}/inventory`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await admin.getByLabel('Email address').waitFor({ state: 'visible', timeout: 90000 });
    await hydrated(admin, 'form', 'onSubmit');
    await admin.getByLabel('Email address').fill(f.user.email); await admin.getByLabel('Password').fill(f.password);
    await admin.getByRole('button', { name: 'Sign in', exact: true }).click();
    await admin.getByRole('navigation', { name: 'Administration' }).waitFor({ timeout: 90000 });
    await admin.getByRole('link', { name: 'Inventory', exact: true }).click();
    await admin.getByText('22 variants · Page 1', { exact: true }).filter({ visible: true }).waitFor({ timeout: 90000 });
    assert.equal(await admin.locator('table:visible tbody tr').count(), 20);
    await admin.getByRole('button', { name: 'Next', exact: true }).click();
    await admin.getByText('22 variants · Page 2', { exact: true }).filter({ visible: true }).waitFor();
    assert.equal(await admin.locator('table:visible tbody tr').count(), 2);
    await admin.getByRole('button', { name: 'Previous', exact: true }).click();
  });
  await step('search, detail and missing inventory use the agreed contract', async () => {
    await search('INV-BROWSER-A');
    const row = admin.locator('table:visible tbody tr');
    assert.deepEqual((await row.locator('td').allTextContents()).slice(5, 8), ['5', '2', '3']);
    await admin.getByRole('link', { name: 'INV-BROWSER-A', exact: true }).click();
    await admin.getByRole('heading', { name: 'Inventory detail', exact: true }).waitFor();
    await admin.getByText('Viewing this page', { exact: false }).count();
    await admin.getByRole('link', { name: 'Back to inventory' }).click();
    await search('INV-BROWSER-C00');
    await admin.getByText('Inventory not initialized', { exact: true }).filter({ visible: true }).waitFor();
    assert.deepEqual((await admin.locator('table:visible tbody tr td').allTextContents()).slice(5, 8), ['—', '—', '—']);
    await search('INV-MADE'); await admin.getByText('Not stock-tracked — made to order', { exact: true }).filter({ visible: true }).waitFor();
    await search('nothing-matches'); await admin.getByRole('heading', { name: 'No matching variants' }).waitFor();
    await search('INV-BROWSER-A');
  });
  await step('selected variant refresh preserves selection and reflects reservations', async () => {
    await customer.goto(`${f.store}/products/${product.slug}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await hydrated(customer, '.variant-field select', 'onChange');
    await customer.getByTestId('product-availability').filter({ hasText: /^In stock$/ }).waitFor();
    await customer.getByLabel('Choose a variant').filter({ visible: true }).selectOption(second.id);
    await customer.getByTestId('product-availability').filter({ hasText: /out of stock/ }).waitFor();
    assert.equal(await customer.getByLabel('Choose a variant').filter({ visible: true }).inputValue(), second.id);
    await customer.getByLabel('Choose a variant').filter({ visible: true }).selectOption(firstId);
    await customer.getByTestId('product-availability').filter({ hasText: /^In stock$/ }).waitFor();
    const final = await stock.reserve({ variantId: firstId, quantity: 3, referenceType: 'ACCEPTANCE', expiresAt: new Date(Date.now() + 600000) });
    const before = await state(); await refresh();
    await customer.getByTestId('product-availability').filter({ hasText: /out of stock/ }).waitFor();
    assert.equal(await customer.getByLabel('Choose a variant').filter({ visible: true }).inputValue(), firstId);
    await admin.getByRole('button', { name: 'Refresh inventory', exact: true }).click();
    await admin.getByRole('cell', { name: 'Out of stock', exact: true }).waitFor();
    assert.deepEqual((await admin.locator('table:visible tbody tr td').allTextContents()).slice(5, 8), ['5', '5', '0']);
    assert.deepEqual(await state(), before);
    await stock.releaseReservation(final.id); await refresh();
    await customer.getByTestId('product-availability').filter({ hasText: /^In stock$/ }).waitFor();
    await customer.screenshot({ path: path.join(evidence, 'selected-variant.png'), fullPage: true });
  });
  await step('read refreshes leave balances, movements and reservations unchanged', async () => {
    const before = await state();
    for (let i = 0; i < 2; i++) {
      await refresh();
      await admin.getByRole('button', { name: 'Refresh inventory', exact: true }).click();
      await admin.getByRole('cell', { name: 'In stock', exact: true }).waitFor();
    }
    const publicData = await (await fetch(`${f.api}/catalogue/products/${product.slug}`)).json();
    assert.doesNotMatch(JSON.stringify(publicData), /quantityOnHand|quantityReserved|actorStaffId|referenceId/);
    assert.deepEqual(await state(), before);
    await admin.screenshot({ path: path.join(evidence, 'inventory.png'), fullPage: true });
  });
  const balanceTable = () => admin.getByRole('table', { name: 'Variant inventory balances', exact: true });
  const expectBalance = async quantities => {
    await admin.waitForFunction(expected => {
      const table = [...document.querySelectorAll('table')].find(t => t.caption?.textContent === 'Variant inventory balances' && t.checkVisibility());
      return table && table.tBodies[0].rows.length === 1 && JSON.stringify([...table.tBodies[0].rows[0].cells].slice(5, 8).map(cell => cell.textContent)) === JSON.stringify(expected);
    }, quantities);
    assert.deepEqual((await balanceTable().locator('tbody tr td').allTextContents()).slice(5, 8), quantities);
  };
  const adjust = async (operation, quantity, reason, accept = true) => {
    await admin.getByLabel('Operation').filter({ visible: true }).selectOption(operation);
    await admin.getByLabel('Quantity').filter({ visible: true }).fill(String(quantity));
    await admin.getByLabel('Adjustment reason').filter({ visible: true }).fill(reason);
    admin.once('dialog', dialog => accept ? dialog.accept() : dialog.dismiss());
    const response = accept ? admin.waitForResponse(r => r.url().endsWith('/adjustments') && r.request().method() === 'POST') : null;
    await admin.getByRole('button', { name: 'Review adjustment', exact: true }).click();
    return response ? await response : null;
  };
  await step('staff initializes stock with reason and actor through the running backend', async () => {
    await search('INV-BROWSER-C00');
    await admin.getByRole('link', { name: 'INV-BROWSER-C00', exact: true }).click();
    await admin.getByRole('heading', { name: 'Initialize stock', exact: true }).waitFor();
    const before = await state();
    await adjust('ADD', 1, 'Initial counted stock', false);
    assert.deepEqual(await state(), before);
    const response = await adjust('ADD', 1, 'Initial counted stock');
    assert.equal(response.status(), 200);
    await admin.getByRole('heading', { name: 'Adjust stock', exact: true }).waitFor();
    await admin.getByRole('cell', { name: 'Initial counted stock', exact: true }).waitFor();
    const initializedVariant = await f.prisma.productVariant.findUniqueOrThrow({ where: { sku: 'INV-BROWSER-C00' } });
    const initialized = await f.prisma.inventory.findUniqueOrThrow({ where: { variantId: initializedVariant.id } });
    const movement = await f.prisma.inventoryMovement.findFirstOrThrow({ where: { inventoryId: initialized.id } });
    assert.equal(movement.actorStaffId, f.user.id);
    assert.equal(movement.movementType, 'ADJUSTMENT_IN');
    assert.equal(movement.quantityBefore, 0);
    await admin.screenshot({ path: path.join(evidence, 'initialized-stock.png'), fullPage: true });
    await admin.getByRole('link', { name: 'Back to inventory' }).click();
    await search('INV-BROWSER-A');
    await admin.getByRole('link', { name: 'INV-BROWSER-A', exact: true }).click();
    await admin.getByRole('heading', { name: 'Adjust stock', exact: true }).waitFor();
  });
  await step('adjustments refresh inventory, product cache and customer product availability', async () => {
    await admin.getByRole('link', { name: 'Open product', exact: true }).click();
    await admin.getByText('On hand: 5 · Reserved: 2', { exact: true }).waitFor();
    await admin.getByRole('link', { name: 'Inventory', exact: true }).click();
    await search('INV-BROWSER-A');
    await admin.getByRole('link', { name: 'INV-BROWSER-A', exact: true }).click();
    let requests = 0;
    const countAdjustment = r => { if (r.url().endsWith('/adjustments') && r.method() === 'POST') requests++; };
    admin.on('request', countAdjustment);
    await admin.route('**/api/backend/admin/inventory/variants/*/adjustments', async route => {
      await new Promise(resolve => setTimeout(resolve, 600)); await route.continue();
    });
    const added = await adjust('ADD', 2, 'New counted pieces');
    assert.equal(added.status(), 200);
    await admin.getByRole('cell', { name: 'New counted pieces', exact: true }).waitFor();
    assert.equal(requests, 1);
    await admin.unroute('**/api/backend/admin/inventory/variants/*/adjustments');
    admin.off('request', countAdjustment);
    await expectBalance(['7', '2', '5']);
    await admin.getByRole('link', { name: 'Open product', exact: true }).click();
    await admin.getByText('On hand: 7 · Reserved: 2', { exact: true }).waitFor();
    await admin.getByRole('link', { name: 'Inventory', exact: true }).click();
    await search('INV-BROWSER-A');
    await admin.getByRole('link', { name: 'INV-BROWSER-A', exact: true }).click();
    const deducted = await adjust('DEDUCT', 5, 'Unreserved stock removed');
    assert.equal(deducted.status(), 200);
    await admin.getByRole('cell', { name: 'Unreserved stock removed', exact: true }).waitFor();
    await expectBalance(['2', '2', '0']);
    await refresh();
    await customer.getByTestId('product-availability').filter({ hasText: /out of stock/ }).waitFor();
    const beforeConflict = await state();
    assert.equal((await adjust('DEDUCT', 1, 'Reserved units must remain')).status(), 409);
    await admin.getByRole('alert').filter({ hasText: /Insufficient available inventory/ }).waitFor();
    assert.deepEqual(await state(), beforeConflict);
    assert.equal((await adjust('ADD', 3, 'Replenished available stock')).status(), 200);
    await admin.getByRole('cell', { name: 'Replenished available stock', exact: true }).waitFor();
    await refresh();
    await customer.getByTestId('product-availability').filter({ hasText: /^In stock$/ }).waitFor();
    await admin.getByLabel('Movement type').filter({ visible: true }).selectOption('RESERVATION');
    await admin.getByRole('table', { name: 'Inventory movement history', exact: true }).getByRole('cell', { name: 'Reserved', exact: true }).first().waitFor();
    await admin.getByLabel('Movement type').filter({ visible: true }).selectOption('ADJUSTMENT_OUT');
    await admin.getByRole('cell', { name: 'Unreserved stock removed', exact: true }).waitFor();
    await admin.screenshot({ path: path.join(evidence, 'adjustments-history.png'), fullPage: true });
    // Populate enough real adjustments to exercise server pagination; restore
    // the starting balance so the remaining 6A regression remains meaningful.
    const statuses = await admin.evaluate(async ({ firstId }) => {
      const statuses = [];
      for (let i = 0; i < 15; i++) {
        const response = await fetch(`/api/backend/admin/inventory/variants/${firstId}/adjustments`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ operation: i === 14 ? 'DEDUCT' : 'ADD', quantity: i === 14 ? 14 : 1, reason: `Pagination count ${i}` }),
        });
        statuses.push(response.status);
      }
      return statuses;
    }, { firstId });
    assert.deepEqual(statuses, Array(15).fill(200));
    await admin.getByLabel('Movement type').filter({ visible: true }).selectOption('');
    await admin.getByRole('button', { name: 'Refresh history', exact: true }).click();
    const historyTable = admin.getByRole('table', { name: 'Inventory movement history', exact: true });
    await historyTable.locator('tbody tr').nth(19).waitFor();
    const firstPageIds = await historyTable.locator('tbody tr').allTextContents();
    const nextPageResponse = admin.waitForResponse(r => r.url().includes(`/variants/${firstId}/movements?`) && new URL(r.url()).searchParams.get('page') === '2');
    await admin.getByRole('button', { name: 'Next movements', exact: true }).click();
    const nextPage = await (await nextPageResponse).json();
    await admin.getByText(`${nextPage.total} movements · Page 2`, { exact: true }).filter({ visible: true }).waitFor();
    await historyTable.locator('tbody tr').first().waitFor();
    const secondPageIds = await historyTable.locator('tbody tr').allTextContents();
    assert.equal(secondPageIds.length, nextPage.items.length);
    assert.ok(secondPageIds.length > 0);
    assert.ok(secondPageIds.every(row => !firstPageIds.includes(row)));
    await admin.screenshot({ path: path.join(evidence, 'history-page-two.png'), fullPage: true });
    await admin.getByRole('link', { name: 'Back to inventory' }).click();
    await search('INV-BROWSER-A');
  });
  await step('removed selection and made-to-order state remain explicit', async () => {
    await customer.getByLabel('Choose a variant').filter({ visible: true }).selectOption(second.id);
    await customer.getByTestId('product-availability').filter({ hasText: /out of stock/ }).waitFor();
    await f.prisma.productVariant.update({ where: { id: second.id }, data: { isActive: false } });
    await refresh(); await customer.getByRole('alert').filter({ hasText: /selected variant is no longer available/ }).waitFor();
    assert.equal(await customer.getByLabel('Choose a variant').filter({ visible: true }).inputValue(), '');
    await customer.getByLabel('Choose a variant').filter({ visible: true }).selectOption(firstId);
    await customer.getByTestId('product-availability').filter({ hasText: /^In stock$/ }).waitFor();
    await customer.goto(`${f.store}/products/${made.slug}`, { waitUntil: 'domcontentloaded' });
    await customer.getByTestId('product-availability').filter({ hasText: /Made to order/ }).waitFor();
  });
  await step('background refresh, API error, missing detail and forbidden states', async () => {
    await admin.route('**/api/backend/admin/inventory?**', async route => { await new Promise(resolve => setTimeout(resolve, 700)); await route.continue(); });
    const refreshed = admin.waitForResponse(r => r.url().includes('/api/backend/admin/inventory?') && r.request().method() === 'GET');
    await admin.getByRole('button', { name: 'Refresh inventory', exact: true }).click();
    // Existing resource-cache behavior keeps the current table visible during
    // background refresh. Scope checks to visible content in preserved routes.
    await admin.getByRole('cell', { name: 'In stock', exact: true }).waitFor();
    await refreshed;
    await admin.unroute('**/api/backend/admin/inventory?**');
    await admin.route('**/api/backend/admin/inventory?**', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ statusCode: 503, message: 'Inventory temporarily unavailable' }) }));
    await admin.getByRole('button', { name: 'Refresh inventory', exact: true }).click();
    await admin.getByRole('alert').filter({ hasText: /temporarily unavailable/ }).waitFor();
    await admin.unroute('**/api/backend/admin/inventory?**');
    await admin.goto(`${f.admin}/inventory/10000000-0000-4000-8000-000000000001`, { waitUntil: 'domcontentloaded' });
    await admin.getByRole('alert').filter({ hasText: /was not found/ }).waitFor();
    await admin.getByRole('link', { name: 'Back to inventory' }).click();
    const role = await f.prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const permission = await f.prisma.permission.findUniqueOrThrow({ where: { code: 'inventory.read' } });
    await f.prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } } });
    try {
      await admin.getByRole('button', { name: 'Refresh inventory', exact: true }).click();
      await admin.getByRole('alert').filter({ hasText: /Access denied/ }).waitFor();
    } finally { await f.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } }); }
    assert.deepEqual(errors, []);
  });
  await stock.releaseReservation(reservation.id);
});
