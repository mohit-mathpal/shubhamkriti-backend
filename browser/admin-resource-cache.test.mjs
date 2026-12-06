import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

test('real React consumers share reads, reuse navigation data, invalidate mutations and isolate sessions', { timeout: 60000 }, async t => {
  const adminRoot = fileURLToPath(new URL('../../admin/', import.meta.url));
  const ts = createRequire(new URL('../../admin/package.json', import.meta.url))('typescript');
  const server = await createServer({
    configFile: false, root: adminRoot,
    resolve: { alias: { '@/lib': fileURLToPath(new URL('../../admin/lib/', import.meta.url)) } },
    optimizeDeps: { noDiscovery: true, include: ['react', 'react-dom/client', 'react/jsx-runtime'], exclude: ['next/image'] },
    plugins: [{
      name: 'admin-resource-cache-regression', enforce: 'pre',
      resolveId(id) { if (['cache-harness', 'next/image'].includes(id)) return `\0${id}`; },
      load(id) {
        if (id === '\0next/image') return 'export default function Image() { return null; }';
        if (id === '\0cache-harness') return `
          import React, { useState } from 'react';
          import { createRoot } from 'react-dom/client';
          import { useResource } from '/features/admin/ui.tsx';
          import { mutation } from '/lib/client.ts';
          import { resourceCache } from '/lib/resource-cache.mjs';
          resourceCache.setSession('fixture-a');
          function Consumer({ id }) {
            const resource = useResource('admin/catalogue/categories');
            return React.createElement('output', { 'data-testid': id }, resource.data?.[0]?.name ?? 'empty');
          }
          function App() {
            const [visible, setVisible] = useState(true);
            const [error, setError] = useState('');
            return React.createElement(React.Fragment, null,
              React.createElement('button', { onClick: () => setVisible(!visible) }, 'Toggle page'),
              React.createElement('button', { onClick: async () => { try { await mutation('admin/catalogue/categories/c', 'PATCH', {}); } catch(e) { setError(e.message); } } }, 'Save category'),
              React.createElement('button', { onClick: () => mutation('/api/auth/logout', 'POST') }, 'Log out'),
              React.createElement('button', { onClick: () => resourceCache.setSession('fixture-b', true) }, 'Switch user'),
              React.createElement('p', { role: 'status' }, error),
              visible && React.createElement(React.Fragment, null, React.createElement(Consumer, { id: 'first' }), React.createElement(Consumer, { id: 'second' })));
          }
          createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null, React.createElement(App)));
        `;
      },
      transform(source, id) {
        if (id.endsWith('.tsx')) return { code: ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText, map: null };
      },
      configureServer(vite) { vite.middlewares.use((req, res, next) => {
        if (req.url !== '/') return next();
        res.setHeader('content-type', 'text/html'); res.end('<div id="root"></div><script type="module" src="/@id/__x00__cache-harness"></script>');
      }); },
    }], server: { host: '127.0.0.1', port: 0, watch: null },
  });
  t.after(() => server.close()); await server.listen();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_EXECUTABLE ? { executablePath: process.env.CHROME_EXECUTABLE } : { channel: 'chrome' }) });
  t.after(() => browser.close());
  const context = await browser.newContext(); const page = await context.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let gets = 0, value = 'user-a', failure = false, release;
  const firstRequest = new Promise(resolve => { release = resolve; });
  await context.route('**/api/**', async route => {
    if (route.request().method() === 'GET') {
      gets++; if (gets === 1) await firstRequest;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ name: value }]) });
    }
    if (route.request().url().endsWith('/auth/logout')) return route.fulfill({ status: 204 });
    if (failure) return route.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"Conflict"}' });
    value = 'updated'; return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.waitForFunction(() => document.querySelectorAll('output').length === 2);
  await page.waitForTimeout(150); assert.equal(gets, 1, 'Strict Mode and simultaneous consumers share the pending request'); release();
  const expectBoth = async name => {
    await page.waitForFunction(expected => [...document.querySelectorAll('output')].length === 2 && [...document.querySelectorAll('output')].every(node => node.textContent === expected), name);
  };
  await expectBoth('user-a');
  await page.getByRole('button', { name: 'Toggle page' }).click(); await page.getByRole('button', { name: 'Toggle page' }).click();
  await expectBoth('user-a'); assert.equal(gets, 1);
  await page.getByRole('button', { name: 'Save category' }).click(); await expectBoth('updated'); assert.equal(gets, 2);
  failure = true; await page.getByRole('button', { name: 'Save category' }).click(); await page.getByRole('status').filter({ hasText: 'Conflict' }).waitFor();
  await expectBoth('updated'); assert.equal(gets, 2);
  await page.getByRole('button', { name: 'Log out' }).click(); await expectBoth('empty'); assert.equal(gets, 2);
  value = 'user-b'; await page.getByRole('button', { name: 'Switch user' }).click(); await expectBoth('user-b'); assert.equal(gets, 3);
  assert.deepEqual(errors, []);
});
