import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

// Uses installed workspace tooling, real React effects/forms/useResource, and
// in-memory HTTP responses. No database, Next server, or production data.
test(
  'real React pricing editors refresh siblings and recover from stale-tab conflicts',
  { timeout: 60000 },
  async (t) => {
    const adminRoot = fileURLToPath(new URL('../../admin/', import.meta.url));
    const adminRequire = createRequire(
      new URL('../../admin/package.json', import.meta.url),
    );
    const ts = adminRequire('typescript');
    const server = await createServer({
      configFile: false,
      root: adminRoot,
      resolve: {
        alias: {
          '@/lib': fileURLToPath(new URL('../../admin/lib/', import.meta.url)),
        },
      },
      optimizeDeps: {
        noDiscovery: true,
        include: ['react', 'react-dom/client', 'react/jsx-runtime'],
        exclude: ['next/link', 'next/image', 'next/navigation'],
      },
      plugins: [
        {
          name: 'pricing-editor-test-harness',
          enforce: 'pre',
          resolveId(id) {
            if (
              id === 'pricing-harness' ||
              ['next/link', 'next/image', 'next/navigation'].includes(id)
            )
              return `\0${id}`;
          },
          load(id) {
            if (id === '\0pricing-harness')
              return `
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { ProductDetail } from '/features/admin/products.tsx';
          import { resourceCache } from '/lib/resource-cache.mjs';
          resourceCache.setSession('pricing-editor-browser-fixture');
          createRoot(document.getElementById('root')).render(React.createElement(ProductDetail, {
            id: 'product', profile: { roles: [{ code: 'ADMIN' }], permissions: ['catalogue.read', 'pricing.read', 'pricing.update'] }
          }));`;
            if (id.startsWith('\0next/'))
              return 'export const useRouter = () => ({}); export default function Stub() { return null; }';
          },
          transform(source, id) {
            if (id.endsWith('.tsx'))
              return {
                code: ts.transpileModule(source, {
                  compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    jsx: ts.JsxEmit.ReactJSX,
                    target: ts.ScriptTarget.ES2022,
                  },
                }).outputText,
                map: null,
              };
          },
          configureServer(vite) {
            vite.middlewares.use((req, res, next) => {
              if (req.url !== '/') return next();
              res.setHeader('content-type', 'text/html');
              res.end(
                '<div id="root"></div><script type="module" src="/@id/__x00__pricing-harness"></script>',
              );
            });
          },
        },
      ],
      server: { host: '127.0.0.1', port: 0, watch: null },
    });
    t.after(() => server.close());
    await server.listen();
    const browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_EXECUTABLE
        ? { executablePath: process.env.CHROME_EXECUTABLE }
        : { channel: 'chrome' }),
    });
    t.after(() => browser.close());
    const context = await browser.newContext();
    const errors = [];
    t.after(() => {
      if (errors.length) t.diagnostic(errors.join('\n'));
    });
    const requests = [];
    let rule = { method: 'PER_GRAM', chargeValue: '10.000000' };
    let version = 'a'.repeat(64);
    let unitPrice = '275.00';
    const configurations = new Map(
      ['A', 'B'].map((id) => [
        id,
        { pricingMode: 'DYNAMIC', fixedSellingPrice: null },
      ]),
    );
    await context.route('**/api/backend/**', async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      const variantId = /variants\/([AB])/.exec(path)?.[1];
      let body;
      let status = 200;
      if (req.method() === 'PUT') {
        const input = req.postDataJSON();
        requests.push({ path, input });
        if (path.endsWith('/making-charges')) {
          if (input.expectedMakingChargeVersion !== version) {
            status = 409;
            body = {
              message:
                'Product making charges changed. Refresh pricing configuration and review the latest values before saving.',
            };
          } else {
            rule = { method: input.method, chargeValue: input.chargeValue };
            version = 'b'.repeat(64);
            unitPrice = '300.31'; // Supplied backend result; no frontend pricing formula.
            body = rule;
          }
        } else {
          configurations.set(variantId, input);
          body = {};
        }
      } else if (path.endsWith('/catalogue/categories')) body = [];
      else if (path.endsWith('/catalogue/products/product'))
        body = {
          id: 'product',
          name: 'Test ring',
          slug: 'test-ring',
          status: 'ACTIVE',
          categoryId: 'category',
          category: { id: 'category', name: 'Rings', status: 'ACTIVE' },
          description: 'Browser fixture',
          metalCategory: 'SILVER',
          fulfilmentType: 'MADE_TO_ORDER',
          media: [],
          options: [],
          variants: ['A', 'B'].map((id) => ({
            id,
            productId: 'product',
            sku: id + '-SKU',
            isActive: true,
            isDefault: id === 'A',
            netMetalWeight: '2.5',
            weightUnit: 'GRAM',
            optionSelections: [],
            pricing: configurations.get(id),
          })),
        };
      else if (path.endsWith('/preview'))
        body = { status: 'AVAILABLE', currency: 'INR', unitPrice };
      else if (path.endsWith('/components')) body = { items: [], total: 0 };
      else
        body = {
          pricing: configurations.get(variantId),
          makingChargeRule: rule,
          makingChargeVersion: version,
        };
      await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    });
    const page = await context.newPage();
    const staleTab = await context.newPage();
    for (const tab of [page, staleTab])
      tab.on('pageerror', (error) => errors.push(error.message));
    const url = server.resolvedUrls.local[0];
    await Promise.all([page.goto(url), staleTab.goto(url)]);
    await page.evaluate(() => {
      window.__pricingFeedback = [];
      window.addEventListener('admin-feedback', (event) =>
        window.__pricingFeedback.push(event.detail),
      );
    });
    const editor = (tab, id) =>
      tab.locator('.variant-card').filter({
        has: tab.getByRole('heading', { name: `${id}-SKU`, exact: true }),
      });
    for (const tab of [page, staleTab]) {
      for (const id of ['A', 'B'])
        await editor(tab, id)
          .getByRole('button', { name: 'Pricing & preview', exact: true })
          .click();
    }
    const charge = (tab, id) =>
      editor(tab, id).locator('input[name="chargeValue"]');
    await Promise.all([
      charge(page, 'A').waitFor(),
      charge(staleTab, 'B').waitFor(),
    ]);
    assert.equal(await charge(staleTab, 'B').inputValue(), '10.000000');
    await charge(page, 'A').fill('20.123456');
    await editor(page, 'A')
      .getByRole('button', { name: 'Save product making charges', exact: true })
      .click();
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('input[name="chargeValue"]')].length ===
          2 &&
        [...document.querySelectorAll('input[name="chargeValue"]')].every(
          (input) => input.value === '20.123456',
        ),
    );
    for (const id of ['A', 'B']) {
      await editor(page, id).getByText('INR 300.31', { exact: true }).waitFor();
    }
    // A separate tab still holds the old shared token. The real error handler
    // refreshes its two editors and exposes the conflict for review.
    await charge(staleTab, 'B').fill('11');
    await editor(staleTab, 'B')
      .getByRole('button', { name: 'Save product making charges', exact: true })
      .click();
    await staleTab
      .getByRole('alert')
      .filter({ hasText: 'Product making charges changed' })
      .waitFor();
    for (const id of ['A', 'B'])
      assert.equal(await charge(staleTab, id).inputValue(), '20.123456');
    assert.equal(rule.chargeValue, '20.123456');
    const variantEditor = editor(page, 'B');
    await variantEditor
      .locator('select[name="pricingMode"]')
      .selectOption('FIXED');
    await variantEditor
      .locator('input[name="fixedSellingPrice"]')
      .fill('99.1234');
    assert.equal(
      await variantEditor
        .locator('input[name="fixedSellingPrice"]')
        .evaluate((input) => input.checkValidity()),
      true,
    );
    await variantEditor
      .getByRole('button', { name: 'Save pricing', exact: true })
      .click();
    try {
      await page.waitForFunction(() =>
        window.__pricingFeedback.includes(
          'Pricing saved and preview refreshed.',
        ),
      );
    } catch (error) {
      throw new Error(
        JSON.stringify({
          requests,
          content: await variantEditor.innerText(),
          errors,
        }),
        { cause: error },
      );
    }
    assert.deepEqual(requests.at(-1).input, {
      pricingMode: 'FIXED',
      fixedSellingPrice: '99.1234',
    });
    assert.equal(rule.chargeValue, '20.123456');
    for (const id of ['A', 'B'])
      assert.equal(await charge(page, id).inputValue(), '20.123456');
    assert.deepEqual(errors, []);
  },
);
