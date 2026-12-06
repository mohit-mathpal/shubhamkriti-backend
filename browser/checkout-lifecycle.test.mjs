import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { Prisma } from '../dist/generated/prisma/client.js';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { integrationEnvironment } from './infrastructure.mjs';

test('6D.3 phase 1: durable original capability survives bag lifecycle and same-request replay', { timeout: 900000 }, async t => {
  const f = await integrationEnvironment({ useRuntimeRole: true, isolatedPorts: true, applications: ['storefront'] });
  let browser;
  const steps = [];
  const step = async (name, run) => { await run(); steps.push({ name, status: 'PASS' }); await writeFile(path.join(process.env.BROWSER_EVIDENCE_DIR, 'lifecycle.json'), JSON.stringify({ database: f.database, steps }, null, 2)); };
  t.after(async () => { await browser?.close(); await f.close(); });
  const login = await fetch(f.api + '/admin/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: f.user.email, password: f.password }) });
  const pair = await login.json();
  const created = await fetch(f.api + '/admin/catalogue/products', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${pair.accessToken}` }, body: JSON.stringify({ categoryId: f.category.id, jewelleryGroupIds: [f.jewelleryGroup.id], name: 'Lifecycle ring', slug: 'lifecycle-ring', description: 'Disposable lifecycle fixture', metalCategory: 'SILVER', fulfilmentType: 'READY_TO_SHIP', status: 'ACTIVE', initialVariant: { sku: 'LIFECYCLE', netMetalWeight: '2', weightUnit: 'GRAM', pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1000.00' } }, makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' } }) });
  assert.equal(created.status, 201);
  const product = await created.json();
  await new InventoryService(f.prisma).stockIn(product.variants[0].id, 10);
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext();
  const post = (route, data) => context.request.post(f.store + route, { headers: { origin: f.store }, data });
  const input = { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Lifecycle test', phone: '+919876543210' } };
  let token; let preview; let request; let key; let attempt; let order; let contextCookie;
  await step('active bag and preview create independent private checkout context', async () => {
    assert.equal((await post('/api/cart/items', { variantId: product.variants[0].id, quantity: 1 })).status(), 200);
    token = (await context.cookies()).find(c => c.name === 'sk_guest_cart').value;
    assert.equal((await context.request.get(f.store + '/api/cart')).status(), 200);
    const response = await post('/api/checkout/preview', input); assert.equal(response.status(), 200);
    preview = await response.json();
    contextCookie = (await context.cookies()).find(c => c.name === 'sk_guest_checkout');
    assert.ok(contextCookie?.httpOnly && contextCookie.sameSite === 'Strict' && contextCookie.expires > Date.now() / 1000);
    request = { ...input, priceAcknowledgementToken: preview.priceAcknowledgement.token }; key = randomUUID();
    const prepared = await post('/api/checkout/attempt', { idempotencyKey: key, request });
    assert.equal(prepared.status(), 200); attempt = await prepared.json();
    assert.equal(attempt.state, 'PREPARED');
    const serialized = JSON.stringify(attempt);
    assert.ok(!serialized.includes(token) && !serialized.includes(preview.priceAcknowledgement.token) && !serialized.includes(key));
  });
  await step('unresolved attempt protects its active bag and rejects same-key changed details', async () => {
    assert.equal((await post('/api/cart/items', { variantId: product.variants[0].id, quantity: 1 })).status(), 409);
    const altered = await post('/api/checkout/attempt', { idempotencyKey: key, request: { ...request, contact: { ...request.contact, recipientName: 'Changed' } } });
    assert.equal(altered.status(), 409); assert.equal((await altered.json()).code, 'IDEMPOTENCY_CONFLICT');
    assert.equal((await post('/api/checkout/attempt', { idempotencyKey: randomUUID(), request })).status(), 409);
  });
  const backendConfirm = (credential, idempotencyKey = key, body = request) => fetch(f.api + '/checkout/confirm', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey, ...(credential ? { 'x-cart-token': credential } : {}) }, body: JSON.stringify(body) });
  await step('Backend commits while saved attempt still has an uncertain client outcome', async () => {
    const response = await backendConfirm(token); assert.equal(response.status, 200); order = await response.json();
    assert.equal((await f.prisma.cart.findUniqueOrThrow({ where: { publicId: preview.cartId } })).status, 'CHECKED_OUT');
    assert.equal(await f.prisma.order.count(), 1); assert.equal(await f.prisma.checkoutPriceAcknowledgement.count(), 0);
  });
  const page = await context.newPage(); page.setDefaultTimeout(60000);
  await step('mount, focus, reconnection, background and page refresh preserve original capability context', async () => {
    await page.goto(f.store + '/cart');
    await page.getByRole('heading', { name: 'Your bag is waiting.', exact: true }).waitFor();
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')); });
    await page.reload(); await page.getByRole('heading', { name: 'Your bag is waiting.', exact: true }).waitFor();
    await context.request.get(f.store + '/api/cart');
    assert.equal((await context.cookies()).find(c => c.name === 'sk_guest_checkout').value, contextCookie.value);
    assert.equal((await (await context.request.get(f.store + '/api/checkout/attempt')).json()).attemptId, attempt.attemptId);
    assert.ok(!(await page.content()).includes(token));
    assert.ok(!(await page.evaluate(() => JSON.stringify([document.cookie, Object.entries(localStorage), Object.entries(sessionStorage)]))).includes(token));
  });
  await step('a new bag cannot overwrite the saved original capability', async () => {
    assert.equal((await post('/api/cart/items', { variantId: product.variants[0].id, quantity: 1 })).status(), 200);
    const newToken = (await context.cookies()).find(c => c.name === 'sk_guest_cart').value;
    assert.notEqual(newToken, token);
    assert.equal((await post('/api/checkout/confirm', { attemptId: attempt.attemptId })).status(), 200);
    const recovered = await (await context.request.get(f.store + '/api/checkout/attempt')).json();
    // The old successful confirmation is retained, while a new bag can be reviewed.
    assert.equal(recovered, null);
    assert.equal(await f.prisma.order.count(), 1);
    const replay = await backendConfirm(token); assert.equal(replay.status, 200); assert.equal((await replay.json()).orderId, order.orderId);
    assert.equal((await backendConfirm(token, randomUUID())).status, 409);
    assert.equal((await backendConfirm(token, key, { ...request, contact: { ...request.contact, recipientName: 'Changed' } })).status, 409);
  });
  await step('same context survives a fresh server module load and retains previous receipt ownership', async () => {
    assert.equal((await post('/api/checkout/preview', input)).status(), 200);
    const original = await fetch(f.api + `/orders/${order.orderId}`, { headers: { 'x-cart-token': token } });
    assert.equal(original.status, 200);
    assert.equal((await fetch(f.api + `/orders/${order.orderId}`)).status, 404);
    assert.equal((await fetch(f.api + `/orders/${order.orderId}`, { headers: { 'x-cart-token': 'A'.repeat(43) } })).status, 404);
    const root = path.join(f.directory, 'sessions', 'guest-checkout');
    const encrypted = await readFile(path.join(root, (await readdir(root)).find(name => name.endsWith('.checkout'))));
    assert.ok(!encrypted.includes(Buffer.from(token)) && !encrypted.includes(Buffer.from(input.contact.recipientName)));
    // A separate process reads the same encrypted vault, without process memory.
    const { execFileSync } = await import('node:child_process');
    const output = execFileSync(process.execPath, ['--import', new URL('../../storefront/test/register.mjs', import.meta.url).href, '--input-type=module', '-e', `import {withCheckoutContext} from ${JSON.stringify(new URL('../../storefront/lib/checkout-vault.ts', import.meta.url).href)}; const r=await withCheckoutContext(new Request('http://localhost',{headers:{cookie:process.env.CONTEXT_COOKIE}}),false,async s=>({retained:s.retained.length,orderId:s.retained[0]?.orderId})); process.stdout.write(JSON.stringify(r.value));`], { cwd: process.cwd(), windowsHide: true, env: { ...process.env, NODE_ENV: 'test', SESSION_DIRECTORY: path.join(f.directory, 'sessions'), SESSION_SECRET: 'browser-session-encryption-secret-000000000000000000000000', CONTEXT_COOKIE: `sk_guest_checkout=${contextCookie.value}` } });
    const recovered = JSON.parse(output); assert.equal(recovered.retained, 1); assert.equal(recovered.orderId, order.orderId);
  });
  await step('invalid and expired guest carts remain rejected', async () => {
    assert.equal((await backendConfirm('A'.repeat(43))).status, 404);
    const expired = await f.prisma.cart.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    await f.prisma.$executeRaw(Prisma.sql`UPDATE "Cart" SET "createdAt"=CURRENT_TIMESTAMP - interval '2 days', "expiresAt"=CURRENT_TIMESTAMP - interval '1 day' WHERE "id"=${expired.id}::uuid`);
    assert.equal((await context.request.get(f.store + '/api/cart')).status(), 404);
    assert.equal(await f.prisma.order.count(), 1);
  });
  await page.screenshot({ path: path.join(process.env.BROWSER_EVIDENCE_DIR, 'lifecycle-bag-refresh.png'), fullPage: true });
});
