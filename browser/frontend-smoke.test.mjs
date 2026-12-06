// Real browsers and real Next processes; deliberately unavailable API to test failure UX.
// This does not count as database-backed catalogue journey acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { frontendProcess } from './frontend-process.mjs';

test('real browser frontend shell and unavailable-API smoke', { timeout: 300000 }, async t => {
  const running = [];
  t.after(async () => { for (const server of running) await server.close(); });
  for (const [application, port] of [['admin', 3101], ['storefront', 3102]]) {
    running.push(await frontendProcess(application, port, {
      API_URL: 'http://127.0.0.1:49999/api/v1', API_BASE_URL: 'http://127.0.0.1:49999/api/v1',
      APP_ORIGIN: `http://127.0.0.1:${port}`, SESSION_SECRET: 'browser-smoke-session-secret-for-disposable-testing-only',
    }));
  }
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }) });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const visible = locator => locator.waitFor({ state: 'visible', timeout: 30000 });
  const evidence = path.resolve('..', '.tmp', 'milestone5a-verification');
  await mkdir(evidence, { recursive: true });
  await t.test('admin unauthenticated protected route shows the real login form', async () => {
    await page.goto('http://127.0.0.1:3101/products');
    await visible(page.getByLabel('Email address'));
    await visible(page.getByRole('button', { name: 'Sign in', exact: true }));
    await page.waitForURL(/\/login$/);
    assert.match(page.url(), /\/login$/);
    await page.screenshot({ path: path.join(evidence, 'admin-login.png'), fullPage: true });
  });
  await t.test('storefront home remains navigable with an unavailable backend', async () => {
    await page.goto('http://127.0.0.1:3102');
    await visible(page.getByRole('link', { name: 'Explore the jewellery', exact: true }));
    await visible(page.getByText('Our catalogue is taking a moment', { exact: true }));
    await page.screenshot({ path: path.join(evidence, 'storefront-home-unavailable.png'), fullPage: true });
  });
  await t.test('discovery shows a retryable error without fabricated products', async () => {
    await page.goto('http://127.0.0.1:3102/products');
    await visible(page.getByRole('searchbox', { name: 'Search jewellery' }));
    assert.equal(await page.getByTestId('product-card').count(), 0);
    await visible(page.getByRole('link', { name: /try again/i }));
  });
  await t.test('mobile storefront navigation works and page fits viewport', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('http://127.0.0.1:3102');
    const menu = page.locator('.mobile-menu summary');
    await menu.click();
    assert.equal(await page.locator('.mobile-menu').evaluate(element => element.open), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: path.join(evidence, 'storefront-mobile-unavailable.png'), fullPage: true });
    assert.deepEqual(pageErrors, []);
  });
  await writeFile(path.join(evidence, 'frontend-smoke-runtime.json'), JSON.stringify({ node: process.version, pageErrors, scope: 'Real browser smoke of shell and unavailable-API states only; no integrated DB journey' }, null, 2));
});
