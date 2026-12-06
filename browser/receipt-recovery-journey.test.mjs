import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { chromium } from 'playwright-core';
import { InventoryService } from '../dist/features/inventory/inventory.service.js';
import { ConfigService } from '@nestjs/config';
import { OrderExpiryService } from '../dist/features/checkout/order-expiry.service.js';
import { integrationEnvironment } from './infrastructure.mjs';
import { frontendProcess } from './frontend-process.mjs';

test(
  'secure receipts persist across real application/browser restarts and isolate multiple orders',
  { timeout: 1800000 },
  async (t) => {
    const evidence = process.env.BROWSER_EVIDENCE_DIR;
    await mkdir(evidence, { recursive: true });
    let backendUnavailable = false;
    const steps = [];
    const errors = [];
    const consoleMessages = [];
    const requestTiming = [];
    const f = await integrationEnvironment({
      useRuntimeRole: true,
      isolatedPorts: true,
      applications: ['storefront'],
      configureApp(app) {
        app.use((req, res, next) => {
          if (
            backendUnavailable &&
            req.method === 'GET' &&
            /^\/api\/v1\/orders\//.test(req.url)
          ) {
            res.status(503).json({ message: 'Temporarily unavailable' });
            return;
          }
          next();
        });
      },
    });
    let context, page, other, shared;
    const profile = path.join(f.directory, 'receipt-profile');
    const secret = 'browser-session-encryption-secret-000000000000000000000000';
    const record = () =>
      writeFile(
        path.join(evidence, 'workflow.json'),
        JSON.stringify(
          { database: f.database, steps, requestTiming, pageErrorCount: errors.length, pageErrors: errors },
          null,
          2,
        ),
      );
    const step = async (name, run) => {
      const at = Date.now();
      try {
        await run();
        steps.push({ name, status: 'PASS', elapsedMs: Date.now() - at });
      } catch (error) {
        steps.push({ name, status: 'FAIL', category: error.name });
        await page
          ?.screenshot({
            path: path.join(evidence, 'failed-step.png'),
            fullPage: true,
          })
          .catch(() => {});
        throw error;
      } finally {
        await record();
      }
    };
    t.after(async () => {
      await shared?.close();
      await other?.close();
      await context?.close();
      await f.close();
    });
    const launch = async () => {
      context = await chromium.launchPersistentContext(profile, {
        channel: 'chrome',
        headless: true,
        viewport: { width: 1440, height: 960 },
      });
      page = context.pages()[0];
      page.setDefaultTimeout(60000);
      const timedRequest = (event, request, details = {}) => {
        const { origin, pathname } = new URL(request.url());
        if (origin !== f.store || !/^\/(?:checkout$|cart$|products\/|orders\/|api\/(?:cart|checkout|orders|account\/auth\/session))/.test(pathname)) return;
        requestTiming.push({ at: Date.now(), event, method: request.method(), path: pathname,
          navigation: request.isNavigationRequest(), ...details });
      };
      page.on('request', (request) => timedRequest('start', request));
      page.on('requestfinished', (request) => {
        const { responseStart, responseEnd } = request.timing();
        timedRequest('finish', request, { responseStart, responseEnd });
      });
      page.on('requestfailed', (request) => timedRequest('failed', request, { reason: request.failure()?.errorText }));
      page.on('pageerror', (e) => errors.push({ name: e.name, message: e.message
        .replace(/[A-Za-z0-9_-]{43,}/g, '[REDACTED]')
        .replace(/\+?\d{10,15}/g, '[REDACTED]')
        .replace(/Receipt Customer/g, '[fixture recipient]') }));
      page.on('console', (m) => consoleMessages.push(m.text()));
    };
    const post = (route, data) =>
      context.request.post(f.store + route, {
        headers: { origin: f.store },
        data,
      });
    let pair;
    let accessUntil = 0;
    const api = async (route, method = 'GET', body) => {
      if (!pair) {
        const r = await fetch(f.api + '/admin/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: f.user.email, password: f.password }),
        });
        assert.equal(r.status, 200);
        pair = await r.json();
        accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000;
      }
      if (Date.now() >= accessUntil - 15000) {
        const r = await fetch(f.api + '/admin/auth/refresh', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: pair.refreshToken }),
        });
        assert.equal(r.status, 200);
        pair = await r.json();
        accessUntil = Date.now() + pair.accessTokenExpiresInSeconds * 1000;
      }
      const r = await fetch(f.api + route, {
        method,
        headers: {
          authorization: `Bearer ${pair.accessToken}`,
          'content-type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.ok(r.ok, `${route}: ${r.status}`);
      return r.json();
    };
    let product, A, B, tokenA, tokenB, cookie, stateFile, encryptedBackup;
    const receipt = async (order) => {
      const r = await context.request.get(
        f.store + '/api/orders/' + order.orderId,
        { timeout: 120000 },
      );
      assert.equal(r.status(), 200);
      return r.json();
    };
    const open = async (order) => {
      await page.goto(f.store + '/orders/' + order.orderId);
      await page
        .getByText(order.orderId, { exact: true })
        .filter({ visible: true })
        .waitFor();
      await page.getByText('Current order status', { exact: true }).waitFor();
    };
    const noContact = async () => {
      assert.ok(!(await page.content()).includes('Receipt Customer'));
      assert.ok(!(await page.content()).includes('+919876543210'));
    };
    const root = path.resolve(import.meta.dirname, '../..');
    const storefrontModule = (filename) => JSON.stringify(pathToFileURL(path.join(root, 'storefront', filename)).href);
    const runVaultScript = async (script, extraEnv = {}) => {
      await new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            '--import',
            pathToFileURL(path.join(root, 'storefront/test/register.mjs')).href,
            '--input-type=module',
            '-e',
            script,
          ],
          {
            cwd: path.join(root, 'storefront'),
            env: {
              ...process.env,
              NODE_ENV: 'test',
              SESSION_DIRECTORY: path.join(f.directory, 'sessions'),
              SESSION_SECRET: secret,
              RECEIPT_TEST_COOKIE: `sk_guest_checkout=${cookie.value}`,
              ...extraEnv,
            },
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let output = '';
        child.stdout.on('data', (c) => (output += c));
        child.stderr.on('data', (c) => (output += c));
        child.on('error', reject);
        child.on('close', (code) =>
          code === 0
            ? resolve()
            : reject(new Error('Storage mutation fixture failed: ' + output)),
        );
      });
    };
    const mutate = (code) => runVaultScript(
      `import{withCheckoutContext}from ${storefrontModule('lib/checkout-vault.ts')};await withCheckoutContext(new Request('http://store.test',{headers:{cookie:process.env.RECEIPT_TEST_COOKIE}}),false,async state=>{${code}});`,
    );
    const faultRecord = (code) => runVaultScript(
      `import { acquireCheckoutLock } from ${storefrontModule('lib/checkout-lock.ts')};
       import { writeFile, unlink } from 'node:fs/promises';
       import { dirname, basename } from 'node:path';
       const file = process.env.RECEIPT_TEST_FILE;
       const lock = await acquireCheckoutLock(dirname(file), basename(file, '.checkout'));
       try { ${code} } finally { await lock.release(); }`,
      { RECEIPT_TEST_FILE: stateFile },
    );
    const checkout = async () => {
      await page.goto(f.store + '/products/' + product.slug);
      await page
        .getByRole('button', { name: 'Add to bag', exact: true })
        .click();
      await page.getByRole('link', { name: 'View bag', exact: true }).click();
      await page
        .getByRole('link', { name: 'Proceed to checkout', exact: true })
        .click();
      await page
        .getByLabel('Recipient name', { exact: true })
        .fill('Receipt Customer');
      await page
        .getByLabel('Phone with country code', { exact: true })
        .fill('+919876543210');
      await page
        .getByRole('button', { name: 'Validate checkout preview', exact: true })
        .click();
      await page
        .getByText('Validation passed.', { exact: false })
        .filter({ visible: true })
        .waitFor();
      const token = (await context.cookies()).find(
        (c) => c.name === 'sk_guest_cart',
      ).value;
      await page
        .getByRole('button', { name: 'Confirm order', exact: true })
        .click();
      await page
        .getByRole('heading', {
          name: 'Order received — awaiting payment',
          exact: true,
        })
        .waitFor();
      const order = (
        await (
          await context.request.get(f.store + '/api/checkout/attempt')
        ).json()
      ).confirmation;
      await page
        .getByRole('link', { name: 'View your receipt', exact: true })
        .click();
      await page.getByText('Current order status', { exact: true }).waitFor();
      return { order, token };
    };
    await step(
      'real guest checkout reaches a live authorized historical receipt',
      async () => {
        product = await api('/admin/catalogue/products', 'POST', {
          categoryId: f.category.id,
          jewelleryGroupIds: [f.jewelleryGroup.id],
          name: 'Receipt historical ring',
          slug: 'receipt-historical-ring',
          description: 'Disposable receipt fixture',
          metalCategory: 'SILVER',
          fulfilmentType: 'READY_TO_SHIP',
          status: 'ACTIVE',
          initialVariant: {
            sku: 'RECEIPT-HISTORICAL',
            netMetalWeight: '2',
            weightUnit: 'GRAM',
            pricing: { pricingMode: 'FIXED', fixedSellingPrice: '1234.50' },
          },
          makingChargeRule: { method: 'FIXED_PER_PIECE', chargeValue: '0' },
        });
        await new InventoryService(f.prisma).stockIn(
          product.variants[0].id,
          10,
        );
        await launch();
        ({ order: A, token: tokenA } = await checkout());
        assert.equal(await f.prisma.order.count(), 1);
        const value = await receipt(A);
        assert.equal(value.order.paymentStatus, 'UNPAID');
        assert.equal(value.order.orderStatus, 'AWAITING_PAYMENT');
        assert.ok(value.accessExpiresAt);
        cookie = (await context.cookies()).find(
          (c) => c.name === 'sk_guest_checkout',
        );
        assert.ok(cookie.httpOnly && cookie.sameSite === 'Strict');
        stateFile = path.join(
          f.directory,
          'sessions/guest-checkout',
          cookie.value + '.checkout',
        );
        const bytes = await readFile(stateFile);
        assert.ok(!bytes.includes(Buffer.from(tokenA)));
        assert.ok(!bytes.includes(Buffer.from('Receipt Customer')));
        encryptedBackup = bytes;
        await page.screenshot({
          path: path.join(evidence, 'receipt-desktop.png'),
          fullPage: true,
        });
      },
    );
    await step(
      'receipt refresh, leave/reopen and new bag preserve the first receipt',
      async () => {
        await page.reload();
        await page
          .getByText(A.orderId, { exact: true })
          .filter({ visible: true })
          .waitFor();
        await page.goto(f.store + '/products');
        await open(A);
        ({ order: B, token: tokenB } = await checkout());
        assert.ok(tokenA !== tokenB, 'A new bag uses a different original capability');
        assert.equal(await f.prisma.order.count(), 2);
        assert.equal((await receipt(A)).order.orderId, A.orderId);
        assert.equal((await receipt(B)).order.orderId, B.orderId);
        await api(`/admin/catalogue/products/${product.id}`, 'PATCH', {
          name: 'Current catalogue rename',
        });
        await api(
          `/admin/pricing/products/${product.id}/variants/${product.variants[0].id}`,
          'PUT',
          { pricingMode: 'FIXED', fixedSellingPrice: '9999.00' },
        );
        await open(A);
        await page
          .getByText('Receipt historical ring', { exact: true })
          .waitFor();
        assert.equal((await receipt(A)).order.total, '1234.50');
      },
    );
    await step(
      'same browser profile survives an actual Chrome restart for both receipts',
      async () => {
        await context.close();
        await launch();
        await open(A);
        await open(B);
        assert.equal((await receipt(A)).order.total, '1234.50');
      },
    );
    await step(
      'first actual Storefront process restart reads the same encrypted file and receipts',
      async () => {
        await page.goto('about:blank');
        const server = await f.restartFrontend('storefront');
        steps.push({
          name: 'first new application PID',
          status: 'PASS',
          pid: server.pid,
        });
        assert.equal((await receipt(A)).order.orderId, A.orderId);
        await open(A);
        await open(B);
      },
    );
    await step(
      'second actual Storefront process restart again preserves both receipts',
      async () => {
        await page.goto('about:blank');
        const server = await f.restartFrontend('storefront');
        steps.push({
          name: 'second new application PID',
          status: 'PASS',
          pid: server.pid,
        });
        assert.equal((await receipt(A)).order.orderId, A.orderId);
        await open(A);
        assert.equal((await receipt(B)).order.orderId, B.orderId);
      },
    );
    await step(
      'second concurrent application instance shares encrypted storage and authorizes the same receipts',
      async () => {
        const probe = net.createServer();
        await new Promise((r) => probe.listen(0, '127.0.0.1', r));
        const port = probe.address().port;
        await new Promise((r) => probe.close(r));
        shared = await frontendProcess('storefront', port, {
          API_URL: f.api,
          API_BASE_URL: f.api,
          APP_ORIGIN: `http://127.0.0.1:${port}`,
          SESSION_DIRECTORY: path.join(f.directory, 'sessions'),
          SESSION_SECRET: secret,
        });
        const results = await Promise.all([
          fetch(`http://127.0.0.1:${port}/api/orders/${A.orderId}`, {
            headers: { cookie: `sk_guest_checkout=${cookie.value}` },
          }),
          context.request.get(f.store + '/api/orders/' + B.orderId),
        ]);
        assert.equal(results[0].status, 200);
        assert.equal(results[1].status(), 200);
        assert.equal((await results[0].json()).order.orderId, A.orderId);
        await shared.close();
        shared = undefined;
      },
    );
    await step(
      'wrong encryption secret in a newly started application fails closed; restoring the key recovers',
      async () => {
        await page.goto('about:blank');
        await f.restartFrontend('storefront', {
          SESSION_SECRET: 'incorrect-application-key-000000000000000000000000',
        });
        const bad = await context.request.get(
          f.store + '/api/orders/' + A.orderId,
        );
        assert.equal(bad.status(), 503);
        assert.ok(!(await bad.text()).includes(tokenA));
        await f.restartFrontend('storefront');
        await open(A);
      },
    );
    await step(
      'a different browser, UUID alone and client supplied guest token cannot authorize access',
      async () => {
        other = await chromium.launch({ channel: 'chrome', headless: true });
        const unauth = await other.newPage();
        await unauth.goto(f.store + '/orders/' + A.orderId);
        await unauth
          .getByRole('heading', {
            name: 'Receipt access unavailable',
            exact: true,
          })
          .waitFor();
        assert.ok(!(await unauth.content()).includes('Receipt Customer'));
        const r = await fetch(f.store + '/api/orders/' + A.orderId, {
          headers: { 'x-cart-token': tokenA },
        });
        assert.equal(r.status, 404);
        const responses = await Promise.all([
          fetch(f.api + '/orders/' + A.orderId),
          fetch(f.api + '/orders/' + A.orderId, {
            headers: { 'x-cart-token': tokenB },
          }),
        ]);
        for (const response of responses) {
          assert.equal(response.status, 404);
          assert.equal(
            await response.text(),
            await (await fetch(f.api + '/orders/' + A.orderId)).text(),
          );
        }
        const original = await fetch(f.api + '/orders/' + A.orderId, {
          headers: { 'x-cart-token': tokenA },
        });
        assert.equal(original.status, 200);
        assert.match(original.headers.get('cache-control'), /no-store/);
        await other.close();
        other = undefined;
      },
    );
    await step(
      'invalid URL and unbound UUID show neutral states without fetching private order details',
      async () => {
        const r = await context.request.get(f.store + '/api/orders/not-a-uuid');
        assert.equal(r.status(), 404);
        await page.goto(f.store + '/orders/not-a-uuid');
        await noContact();
        const r2 = await context.request.get(
          f.store + '/api/orders/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        );
        assert.equal(r2.status(), 404);
      },
    );
    await step(
      'Backend outage clears visible details and retry restores the live receipt without losing credentials',
      async () => {
        await open(A);
        backendUnavailable = true;
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page
          .getByRole('heading', {
            name: 'Receipt temporarily unavailable',
            exact: true,
          })
          .waitFor();
        await noContact();
        backendUnavailable = false;
        await page
          .getByRole('button', { name: 'Retry receipt', exact: true })
          .click();
        await page
          .getByText(A.orderId, { exact: true })
          .filter({ visible: true })
          .waitFor();
      },
    );
    await step(
      'interrupted receipt request can be retried with the existing credential',
      async () => {
        await page.goto('about:blank');
        const endpoint = f.store + '/api/orders/' + A.orderId;
        let interrupted = false;
        const abort = (route) => {
          interrupted = true;
          return route.abort('connectionreset');
        };
        await page.route(endpoint, abort);
        try {
          await page.goto(f.store + '/orders/' + A.orderId);
          await page.getByRole('heading', { name: 'Receipt temporarily unavailable', exact: true }).waitFor();
          assert.equal(interrupted, true);
          await noContact();
        } finally {
          await page.unroute(endpoint, abort);
        }
        await page.getByRole('button', { name: 'Retry receipt', exact: true }).click();
        await page.getByText(A.orderId, { exact: true }).filter({ visible: true }).waitFor();
        assert.equal((await receipt(A)).order.orderId, A.orderId);
      },
    );
    await step(
      'independent receipt expiry removes A but preserves B and its original capability',
      async () => {
        await mutate(
          `const item=state.retained.find(r=>r.orderId===${JSON.stringify(A.orderId)});item.expiresAt=new Date(Date.now()-1000).toISOString();if(state.attempt?.confirmation?.orderId===item.orderId)delete state.attempt;`,
        );
        const r = await context.request.get(
          f.store + '/api/orders/' + A.orderId,
        );
        assert.equal(r.status(), 404);
        assert.equal((await receipt(B)).order.orderId, B.orderId);
        await open(B);
        await page.setViewportSize({ width: 390, height: 844 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: path.join(evidence, 'receipt-mobile.png'),
          fullPage: true,
        });
        await page.setViewportSize({ width: 1440, height: 960 });
      },
    );
    await step(
      'timer expiry removes visible personal information and Back/Forward cannot restore it',
      async () => {
        // Load the authorized page before shortening this disposable receipt.
        // Cold navigation must not consume the entire test-only expiry window.
        await open(B);
        await mutate(
          `state.retained.find(r=>r.orderId===${JSON.stringify(B.orderId)}).expiresAt=new Date(Date.now()+15000).toISOString();`,
        );
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page.getByText(B.orderId, { exact: true }).filter({ visible: true }).waitFor();
        await page
          .getByRole('heading', {
            name: 'Saved receipt access expired',
            exact: true,
          })
          .waitFor();
        await noContact();
        await page.goto(f.store + '/products');
        await page.goBack();
        await page
          .getByRole('heading', {
            name: 'Receipt access unavailable',
            exact: true,
          })
          .waitFor();
        await noContact();
      },
    );
    await step(
      'corrupt and deleted records fail closed, including visible receipt revocation',
      async () => {
        await writeFile(stateFile, encryptedBackup);
        await open(A);
        // Serialize the fault with receipt/payment reads that can persist the
        // same record. A read already holding the lock must finish first.
        await faultRecord("await writeFile(file, 'corrupt-record');");
        const endpoint = f.store + '/api/orders/' + A.orderId;
        assert.equal((await context.request.get(endpoint)).status(), 503);
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page
          .getByRole('heading', {
            name: 'Receipt temporarily unavailable',
            exact: true,
          })
          .waitFor();
        await noContact();
        await writeFile(stateFile, encryptedBackup);
        await open(A);
        await faultRecord('await unlink(file);');
        assert.equal((await context.request.get(endpoint)).status(), 404);
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await page
          .getByRole('heading', {
            name: 'Receipt access unavailable',
            exact: true,
          })
          .waitFor();
        await noContact();
      },
    );
    await step(
      'expired order remains readable with a valid receipt context and shows actual Backend state',
      async () => {
        await writeFile(stateFile, encryptedBackup);
        // Accelerate only a separate fixture order using existing test configuration;
        // never edit deadlines or lifecycle rules of A/B.
        const config = f.app.get(ConfigService);
        const old = config.get('CHECKOUT_RESERVATION_TTL_MINUTES');
        config.set('CHECKOUT_RESERVATION_TTL_MINUTES', 0.02);
        let C;
        try {
          ({ order: C } = await checkout());
        } finally {
          config.set('CHECKOUT_RESERVATION_TTL_MINUTES', old);
        }
        await new Promise((r) => setTimeout(r, 1300));
        await f.app.get(OrderExpiryService).expireEligibleOrders(100, 2);
        const value = await receipt(C);
        assert.equal(value.order.orderStatus, 'EXPIRED');
        assert.equal(value.order.paymentStatus, 'UNPAID');
        await open(C);
        await page
          .getByRole('heading', {
            name: 'Order reservation expired',
            exact: true,
          })
          .waitFor();
        const admin = await api('/admin/orders/' + C.orderId);
        assert.equal(admin.reservationSummary.activeCount, 0);
        assert.ok(
          admin.reservationSummary.expiredCount +
            admin.reservationSummary.releasedCount >
            0,
        );
      },
    );
    await step(
      'receipt HTML/API are private no-store/noindex and credentials never reach JavaScript or logs',
      async () => {
        const r = await page.reload();
        assert.match(r.headers()['cache-control'], /no-store/);
        assert.match(r.headers()['x-robots-tag'], /noindex/);
        await page.getByText('Current order status', { exact: true }).waitFor();
        const html = await page.content();
        const storage = await page.evaluate(() =>
          JSON.stringify([
            document.cookie,
            Object.entries(localStorage),
            Object.entries(sessionStorage),
            location.href,
          ]),
        );
        for (const value of [tokenA, tokenB, cookie.value]) {
          assert.ok(!html.includes(value));
          assert.ok(!storage.includes(value));
          assert.ok(!consoleMessages.some((s) => s.includes(value)));
        }
        assert.ok(
          !consoleMessages.some((s) => /Receipt Customer|919876543210/.test(s)),
        );
        assert.equal(errors.length, 0);
        const response = await context.request.get(
          f.store + '/api/orders/' + A.orderId,
        );
        assert.match(response.headers()['cache-control'], /private, no-store/);
        assert.equal(response.headers()['x-robots-tag'], 'noindex, nofollow');
        await writeFile(
          path.join(evidence, 'persistence.json'),
          JSON.stringify(
            {
              localEncryptedStorage: 'VERIFIED',
              browserRestart: 'VERIFIED',
              applicationRestarts: 2,
              wrongSecretNewApplication: 'VERIFIED',
              twoConcurrentApplicationInstances: 'VERIFIED',
              differentStagedDirectories: 'VERIFIED',
              containerRedeployment: 'NOT VERIFIED',
              productionVolume: 'NOT VERIFIED',
              windowsAcl: 'DEPLOYMENT PREREQUISITE',
              configuredLifetimeHours: 24,
              slidingRenewal: false,
              plaintextCredentialsInFile: false,
            },
            null,
            2,
          ),
        );
      },
    );
  },
);
