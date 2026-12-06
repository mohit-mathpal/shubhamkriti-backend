import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { integrationEnvironment } from './infrastructure.mjs';
import { DevelopmentDeliveryService } from '../dist/features/auth/delivery.service.js';
import { address, call, good, guestOrder, password, product, register, staff } from './wave1-support.mjs';

test('Wave 1 integrated browser acceptance across Backend, Admin and Storefront', { timeout: 1200000 }, async t => {
  const evidence = process.env.BROWSER_EVIDENCE_DIR;
  assert.ok(evidence); await mkdir(evidence, { recursive: true });
  const f = await integrationEnvironment({ isolatedPorts: true });
  f.renewTokens = true;
  let browser;
  t.after(async () => { await browser?.close(); await f.close(); });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  const page = await context.newPage(); page.setDefaultTimeout(45000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const steps = [];
  const journey = async (name, work) => t.test(name, async () => {
    const at = Date.now();
    try { await work(); steps.push({ name, status: 'PASS', durationMs: Date.now() - at }); }
    catch(e) { steps.push({ name, status: 'FAIL', category: e.name }); await page.screenshot({ path: path.join(evidence, `failed-${steps.length}.png`), fullPage: true }).catch(() => {}); throw e; }
    finally { await writeFile(path.join(evidence, 'wave1-journeys.json'), JSON.stringify({ steps, pageErrorCount: errors.length }, null, 2)); }
  });
  const admin = await staff(f);
  const p = await product(f, admin);
  await journey('Authentication forms cannot submit before hydration', async () => {
    const htmlOnly = await browser.newContext({ javaScriptEnabled: false });
    try {
      const signIn = await htmlOnly.newPage();
      await signIn.goto(f.store + '/account/login');
      assert.equal(await signIn.locator('form.account-form').getAttribute('method'), 'post');
      assert.ok(await signIn.getByRole('button', { name: 'Sign in', exact: true }).isDisabled());
    } finally {
      await htmlOnly.close();
    }
  });
  // Exclude Next's cold compiler startup from interaction timeouts. These are
  // real read requests; session still must return the signed-out 401 response.
  for (const route of ['/account', '/account/register', '/api/account/auth/session']) {
    const response = await fetch(f.store + route, { signal: AbortSignal.timeout(120000) });
    assert.equal(response.status, route.includes('/api/') ? 401 : 200);
    await response.body?.cancel();
  }
  const email = 'browser-a@wave1.test';
  const login = async (target, origin, userEmail, userPassword = password) => {
    await target.goto(origin + '/account/login');
    await target.getByLabel('Email address', { exact: true }).fill(userEmail);
    await target.getByLabel('Password', { exact: true }).fill(userPassword);
    await target.getByRole('button', { name: 'Sign in', exact: true }).click();
    await target.getByRole('heading', { name: /Hello,/ }).waitFor();
  };
  const registerUI = async (target, userEmail) => {
    await target.goto(f.store + '/account/register');
    await target.getByLabel('First name', { exact: true }).fill('Browser');
    await target.getByLabel('Last name', { exact: true }).fill('Customer');
    await target.getByLabel('Sign-in email', { exact: true }).fill(userEmail);
    await target.getByLabel('Mobile number with country code', { exact: true }).fill('+919876543210');
    await target.getByLabel('Password', { exact: true }).fill(password);
    await target.getByRole('button', { name: 'Create account', exact: true }).click();
    await target.getByRole('heading', { name: 'Hello, Browser', exact: true }).waitFor();
  };
  const addAddress = async label => {
    await page.getByRole('link', { name: 'Add address', exact: true }).click();
    const fields = { 'Address label (optional)': label, 'Recipient name': address.recipientName, 'Recipient mobile with country code': address.recipientPhone, 'Address line 1': address.addressLine1, 'Locality': address.locality, 'City': address.city, 'State': address.state, 'Postal code': address.postalCode };
    for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByRole('button', { name: 'Save address', exact: true }).click();
    await page.getByRole('heading', { name: label, exact: true }).waitFor();
  };
  let a, b, receipt;
  await journey('Journey 1 — registration, profile, two addresses, default/edit/delete, logout/login and persistence', async () => {
    await page.goto(f.store);
    await page.getByRole('link', { name: 'Sign in', exact: true }).waitFor();
    await registerUI(page, email);
    await page.getByRole('link', { name: 'Profile', exact: true }).click();
    await page.getByLabel('First name', { exact: true }).fill('Persisted');
    await page.getByRole('button', { name: 'Save profile', exact: true }).click();
    await page.getByText('Your profile has been updated.', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Addresses', exact: true }).click();
    await addAddress('Home'); await addAddress('Office');
    const office = page.locator('section.account-card').filter({ has: page.getByRole('heading', { name: 'Office', exact: true }) });
    await office.getByRole('button', { name: 'Set as default', exact: true }).click();
    await page.getByText('Default address updated.', { exact: true }).waitFor();
    await page.getByRole('heading', { name: /^Office\s*Default$/ }).waitFor();
    await page.locator('section.account-card').filter({ has: page.getByRole('heading', { name: 'Home', exact: true }) }).getByRole('link', { name: 'Edit address', exact: true }).click();
    await page.getByLabel('City', { exact: true }).fill('Udaipur');
    await page.getByRole('button', { name: 'Save address', exact: true }).click();
    await page.getByText(/Udaipur/).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('section.account-card').filter({ has: page.getByRole('heading', { name: 'Home', exact: true }) }).getByRole('button', { name: 'Delete address', exact: true }).click();
    await page.getByText('Address removed.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await login(page, f.store, email);
    await page.getByRole('heading', { name: 'Hello, Persisted', exact: true }).waitFor();
    await page.reload(); await page.getByRole('heading', { name: 'Hello, Persisted', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Addresses', exact: true }).click();
    await page.getByRole('heading', { name: /^Office\s*Default$/ }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Home', exact: true }).count(), 0);
    await page.screenshot({ path: path.join(evidence, 'account-addresses-desktop.png'), fullPage: true });
    a = { email, pair: await good(f, '/customer/auth/login', { method: 'POST', data: { email, password } }) };
    a.me = await good(f, '/customer/auth/me', { pair: a.pair });
  });
  await journey('Journey 2 — eligible order history/detail and immutable historical address', async () => {
    receipt = await guestOrder(f, p, email);
    await good(f, `/customer/orders/${receipt.order.orderId}/claim`, { pair: a.pair, method: 'POST', headers: { 'x-cart-token': receipt.token } });
    await page.goto(f.store + '/account/orders');
    await page.getByRole('link', { name: new RegExp(receipt.order.orderId) }).click();
    await page.getByText(receipt.order.orderId, { exact: true }).waitFor();
    await page.getByRole('heading', { name: p.name, exact: true }).waitFor();
    await page.getByText(address.addressLine1, { exact: false }).waitFor();
    const saved = (await good(f, '/customer/addresses', { pair: a.pair }))[0];
    await good(f, `/customer/addresses/${saved.id}`, { pair: a.pair, method: 'PATCH', data: { addressLine1: 'Current address changed' } });
    await page.reload(); await page.getByText(address.addressLine1, { exact: false }).waitFor();
    assert.equal((await good(f, `/customer/orders/${receipt.order.orderId}`, { pair: a.pair })).deliveryAddress.addressLine1, address.addressLine1);
    await page.screenshot({ path: path.join(evidence, 'customer-order-detail.png'), fullPage: true });
  });
  await journey('Journey 3 — cross-customer profile, address and order isolation through UI and direct APIs', async () => {
    b = await register(f, 'browser-b');
    const other = await good(f, '/customer/addresses', { pair: b.pair, method: 'POST', data: address });
    const foreign = await guestOrder(f, p, b.email);
    await good(f, `/customer/orders/${foreign.order.orderId}/claim`, { pair: b.pair, method: 'POST', headers: { 'x-cart-token': foreign.token } });
    assert.equal((await call(f, `/customer/addresses/${other.id}`, { pair: a.pair })).status, 404);
    assert.equal((await call(f, `/customer/orders/${foreign.order.orderId}`, { pair: a.pair })).status, 404);
    assert.equal((await call(f, `/customer/profile/${b.me.customer.id}`, { pair: a.pair })).status, 404);
    assert.equal(await page.evaluate(async id => (await fetch('/api/account/addresses/' + id)).status, other.id), 404);
    await page.goto(f.store + '/account/orders/' + foreign.order.orderId);
    await page.getByRole('alert').filter({ hasText: 'Order was not found' }).waitFor();
    assert.equal(await page.getByText(foreign.order.orderId, { exact: true }).count(), 0);
  });
  await journey('Journey 4 — real guest checkout before registration, explicit saved-receipt linking and unrelated rejection', async () => {
    const guestContext = await browser.newContext();
    const guestPage = await guestContext.newPage(); guestPage.setDefaultTimeout(45000);
    try {
      await guestPage.goto(f.store + '/products/' + p.slug);
      await guestPage.getByRole('button', { name: 'Add to bag', exact: true }).click();
      await guestPage.getByRole('link', { name: 'View bag', exact: true }).click();
      await guestPage.getByRole('link', { name: 'Proceed to checkout', exact: true }).click();
      await guestPage.getByLabel('Recipient name', { exact: true }).fill('Guest Customer');
      await guestPage.getByLabel('Phone with country code', { exact: true }).fill('+919876543210');
      await guestPage.getByLabel('Email (optional)', { exact: true }).fill('browser-guest@wave1.test');
      await guestPage.getByRole('button', { name: 'Validate checkout preview', exact: true }).click();
      await guestPage.getByRole('button', { name: 'Confirm order', exact: true }).click();
      await guestPage.getByRole('heading', { name: /Order received/ }).waitFor();
      const attempt = await (await guestContext.request.get(f.store + '/api/checkout/attempt')).json();
      const id = attempt.confirmation.orderId;
      await registerUI(guestPage, 'browser-guest@wave1.test');
      await guestPage.getByRole('link', { name: 'Orders', exact: true }).click();
      await guestPage.getByText('No orders are linked to your account yet.', { exact: true }).waitFor();
      assert.equal((await call(f, `/customer/orders/${id}/claim`, { pair: b.pair, method: 'POST' })).status, 404);
      await guestPage.getByRole('button', { name: 'Link this order', exact: true }).click();
      await guestPage.getByText(id, { exact: true }).waitFor();
      assert.equal((await call(f, `/customer/orders/${id}`, { pair: b.pair })).status, 404);
      await guestPage.goto(f.store + '/checkout');
      await guestPage.getByRole('heading', { name: /Order received/ }).waitFor();
    } finally { await guestContext.close(); }
  });
  await journey('Journey 5 — authorised Admin search/profile/addresses/orders and permission denial', async () => {
    await f.prisma.customer.createMany({ data: Array.from({ length: 21 }, (_, i) => ({ firstName: 'Paging', lastName: `Customer ${i}`, email: `paging-${i}@wave1.test` })) });
    const adminContext = await browser.newContext(); const adminPage = await adminContext.newPage(); adminPage.setDefaultTimeout(45000);
    try {
      await adminPage.goto(f.admin + '/login');
      await adminPage.getByLabel('Email address').filter({ visible: true }).fill(f.user.email);
      await adminPage.getByLabel('Password').filter({ visible: true }).fill(f.password);
      await adminPage.getByRole('button', { name: 'Sign in', exact: true }).click();
      await adminPage.getByRole('link', { name: 'Customers', exact: true }).click();
      await adminPage.getByRole('button', { name: 'Next page', exact: true }).click();
      await adminPage.getByText(/Page 2 ·/).waitFor();
      await adminPage.getByRole('button', { name: 'Previous page', exact: true }).click();
      await adminPage.getByText(/Page 1 ·/).waitFor();
      for (const q of ['Persisted', email, '+919876543210']) {
        await adminPage.getByLabel('Search customers', { exact: true }).filter({ visible: true }).fill(q);
        await adminPage.getByRole('button', { name: 'Search', exact: true }).click();
        await adminPage.getByRole('link', { name: 'Persisted Customer', exact: true }).waitFor();
      }
      await adminPage.getByRole('link', { name: 'Persisted Customer', exact: true }).click();
      await adminPage.getByRole('heading', { name: 'Saved addresses', exact: true }).waitFor();
      await adminPage.getByText('Current address changed', { exact: false }).waitFor();
      await adminPage.getByRole('link', { name: receipt.order.orderId, exact: true }).waitFor();
      await adminPage.screenshot({ path: path.join(evidence, 'admin-customer-detail.png'), fullPage: true });
      const role = await f.prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
      const permission = await f.prisma.permission.findUniqueOrThrow({ where: { code: 'customers.read' } });
      await f.prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } } });
      try { await adminPage.reload(); await adminPage.getByRole('heading', { name: 'Access denied', exact: true }).waitFor(); assert.equal((await call(f, '/admin/customers', { pair: admin })).status, 403); }
      finally { await f.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } }); }
    } finally { await adminContext.close(); }
  });
  await journey('Journey 6 — authentication isolation, cookie privacy, mobile access, password recovery and revoked/expired sessions', async () => {
    await page.goto(f.store + '/account');
    const cookies = (await context.cookies()).filter(c => c.name === 'sk_customer');
    assert.equal(cookies.length, 1); assert.ok(cookies[0].httpOnly); assert.equal(cookies[0].sameSite, 'Strict');
    const storage = await page.evaluate(() => JSON.stringify([document.cookie, Object.entries(localStorage), Object.entries(sessionStorage)]));
    assert.ok(!storage.includes(cookies[0].value) && !storage.includes(a.pair.accessToken) && !storage.includes(a.pair.refreshToken));
    assert.equal((await call(f, '/admin/customers', { pair: a.pair })).status, 403);
    assert.equal((await call(f, '/customer/profile', { pair: admin })).status, 403);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText('Menu', { exact: true }).click();
    await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Your account', exact: true }).click();
    await page.getByRole('heading', { name: 'Hello, Persisted', exact: true }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
    await page.screenshot({ path: path.join(evidence, 'account-mobile.png'), fullPage: true });
    await page.goto(f.store + '/account/forgot-password');
    await page.getByLabel('Email address', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send recovery instructions', exact: true }).click();
    await page.getByText(/If an eligible account exists/).waitFor();
    const token = f.app.get(DevelopmentDeliveryService).takeResetToken(email, 'customer'); assert.ok(token);
    await page.goto(f.store + '/account/reset-password#token=' + token);
    await page.getByLabel('New password', { exact: true }).fill('Browser-New-Password-42!');
    await page.getByRole('button', { name: 'Update password', exact: true }).click();
    await page.getByText('Password changed. Sign in with your new password.', { exact: true }).waitFor();
    assert.ok(!page.url().includes(token));
    assert.ok(!(await readFile(path.join(evidence, 'backend-http.jsonl'), 'utf8')).includes(token));
    assert.equal((await call(f, '/customer/auth/reset-password', { method: 'POST', data: { token, newPassword: password } })).status, 401);
    await page.goto(f.store + '/account/profile'); await page.getByRole('link', { name: 'Sign in', exact: true }).first().waitFor();
    await login(page, f.store, email, 'Browser-New-Password-42!');
    await f.prisma.authSession.updateMany({ where: { customerAccountId: a.me.accountId }, data: { expiresAt: new Date(Date.now() - 1) } });
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
    await login(page, f.store, email, 'Browser-New-Password-42!');
    await f.prisma.authSession.updateMany({ where: { customerAccountId: a.me.accountId }, data: { expiresAt: new Date(Date.now() - 1) } });
    await page.reload(); await page.getByRole('link', { name: 'Sign in', exact: true }).first().waitFor();
    const missing = await context.request.post(f.store + '/api/account/profile', { headers: { origin: 'https://foreign.test' }, data: { firstName: 'No' } });
    assert.equal(missing.status(), 403);
    for (let i = 0; i < 11; i++) {
      const response = await context.request.post(f.store + '/api/account/auth/login', { headers: { origin: f.store }, data: { email: 'browser-limit@wave1.test', password: 'Invalid-Password-42!' } });
      assert.equal(response.status(), i === 10 ? 429 : 401);
    }
    for (let i = 0; i < 6; i++) {
      const response = await context.request.post(f.store + '/api/account/auth/forgot-password', { headers: { origin: f.store }, data: { email: 'browser-limit@wave1.test' } });
      assert.equal(response.status(), i === 5 ? 429 : 202);
    }
    assert.deepEqual(errors, []);
  });
});
