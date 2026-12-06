import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium, devices } from 'playwright-core';
import sharp from 'sharp';
import { integrationEnvironment } from '../browser/infrastructure.mjs';
import { good, staff } from '../browser/wave1-support.mjs';

const [directory, output] = process.argv.slice(2);
assert.ok(
  directory && output,
  'Pass a production-built storefront directory and JSON evidence path',
);
assert.equal(process.env.TEST_DATABASE_DISPOSABLE, 'true');
const repeats = Number(process.env.CATALOGUE_SAMPLES ?? 30);
assert.ok(Number.isInteger(repeats) && repeats > 0);
const identityDelayMs = Number(
  process.env.CATALOGUE_TEST_IDENTITY_DELAY_MS ?? 0,
);
assert.ok(Number.isFinite(identityDelayMs) && identityDelayMs >= 0);
const poolEvents = [];
let proxyRequests = [];
const renderCapacity = process.env.CATALOGUE_RENDER_CAPACITY === 'true';
const shopperLoads = renderCapacity ? [1, 5, 10, 20] : [1];
let benchmarkPool;
let background;

async function runBackgroundShoppers(api, count) {
  const read = async (suffix) => {
    try {
      const response = await fetch(
        `${api}/catalogue/products/wave-two-0${suffix}`,
        {
          headers: { 'x-catalogue-benchmark-background': '1' },
          signal: AbortSignal.timeout(30000),
        },
      );
      await response.arrayBuffer();
      return response.status;
    } catch (error) {
      return error.name;
    }
  };
  const mode = process.env.CATALOGUE_BENCH_DETAIL_MODE;
  return Promise.all(
    Array.from({ length: count }, async () => {
      if (mode === 'full') return [await read('')];
      if (mode === 'serial') {
        const identity = await read('/identity');
        return identity === 200
          ? [identity, await read('/purchase')]
          : [identity];
      }
      return Promise.all([read('/identity'), read('/purchase')]);
    }),
  );
}
const now = () => performance.timeOrigin + performance.now();
const reserved = createServer();
await new Promise((resolvePort) =>
  reserved.listen(0, '127.0.0.1', resolvePort),
);
const port = reserved.address().port;
await new Promise((resolvePort) => reserved.close(resolvePort));
const nextOrigin = `http://127.0.0.1:${port}`;
const proxy = createHttpsServer(
  {
    cert: await readFile(
      process.env.CATALOGUE_TLS_CERT ??
        new URL('../../.tmp/storefront-wave1/https.crt', import.meta.url),
    ),
    key: await readFile(
      process.env.CATALOGUE_TLS_KEY ??
        new URL('../../.tmp/storefront-wave1/https.key', import.meta.url),
    ),
  },
  (incoming, response) => {
    const url = new URL(incoming.url, nextOrigin);
    const requestTiming =
      url.pathname === '/products/wave-two-0'
        ? {
            start: now(),
            rsc: incoming.headers.rsc === '1',
            prefetch: Boolean(
              incoming.headers['next-router-prefetch'] ||
              incoming.headers['next-router-segment-prefetch'],
            ),
          }
        : undefined;
    if (requestTiming) proxyRequests.push(requestTiming);
    const upstream = request(
      nextOrigin + incoming.url,
      {
        method: incoming.method,
        headers: { ...incoming.headers, 'x-forwarded-proto': 'https' },
      },
      (result) => {
        if (requestTiming) requestTiming.headers = now();
        response.writeHead(result.statusCode, result.headers);
        result.pipe(response);
      },
    );
    upstream.on('error', () => {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(502);
      response.end();
    });
    response.on('close', () => {
      if (!response.writableFinished) upstream.destroy();
    });
    incoming.pipe(upstream);
  },
);
await new Promise((resolveProxy) => proxy.listen(0, '127.0.0.1', resolveProxy));
const secureOrigin = `https://127.0.0.1:${proxy.address().port}`;
const origin =
  process.env.CATALOGUE_TEST_DIRECT_HTTP === 'true' ? nextOrigin : secureOrigin;
let backendCalls = [];
const f = await integrationEnvironment({
  isolatedPorts: true,
  applications: [],
  observePool(pool) {
    benchmarkPool = pool;
    const connect = pool.connect.bind(pool);
    pool.connect = (callback) => {
      if (callback) return connect(callback);
      const event = {
        start: now(),
        total: pool.totalCount,
        idle: pool.idleCount,
        waiting: pool.waitingCount,
      };
      poolEvents.push(event);
      return connect().finally(() => {
        event.end = now();
      });
    };
  },
  configureApp(app) {
    app.use((req, res, next) => {
      if (
        req.path.startsWith('/api/v1/catalogue/') ||
        req.path.startsWith('/api/v1/media/')
      ) {
        const isBackground =
          req.get('x-catalogue-benchmark-background') === '1';
        const call = { path: req.path, start: now(), isBackground };
        backendCalls.push(call);
        res.once('finish', () => {
          call.end = now();
          call.status = res.statusCode;
        });
        if (
          background &&
          !background.promise &&
          !isBackground &&
          /^\/api\/v1\/catalogue\/products\/wave-two-0(?:\/(?:identity|purchase))?$/.test(
            req.path,
          )
        ) {
          background.promise = runBackgroundShoppers(
            f.api,
            background.shoppers - 1,
          );
        }
      }
      if (
        identityDelayMs &&
        req.path === '/api/v1/catalogue/products/wave-two-0/identity'
      ) {
        setTimeout(next, identityDelayMs);
        return;
      }
      next();
    });
  },
}).catch((error) => {
  proxy.close();
  throw error;
});

// Keep the default fixture deterministic. An optional local PNG can measure a
// representative photograph without contacting its provider.
async function fixturePhoto() {
  if (process.env.CATALOGUE_IMAGE_PATH) {
    const bytes = await readFile(process.env.CATALOGUE_IMAGE_PATH);
    assert.equal((await sharp(bytes).metadata()).format, 'png');
    return bytes;
  }
  const width = 1600;
  const height = 1600;
  const pixels = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const x = (i % width) - width / 2;
    const y = Math.floor(i / width) - height / 2;
    const tint = Math.abs(Math.hypot(x, y) - 430) < 32 ? 110 : 0;
    const texture = Math.floor(
      11 * Math.sin(i * 11.7) + 7 * Math.cos(i / 17.2),
    );
    pixels[i * 3] = 227 - texture;
    pixels[i * 3 + 1] = 224 - tint / 2 + texture;
    pixels[i * 3 + 2] = 218 - tint + texture;
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function seed() {
  const source = await fixturePhoto();
  const { width, height } = await sharp(source).metadata();
  const images =
    process.env.CATALOGUE_VERIFY_MEDIA_LIFECYCLE === 'true'
      ? [
          ['a', 'b'],
          ['c', 'd'],
        ]
      : [
          ['a', 'b'],
          ['a', 'b'],
        ];
  const keys = images.map((pair) =>
    pair.map((letter) => `${letter.repeat(32)}.png`),
  );
  await mkdir(join(f.directory, 'media'), { recursive: true });
  await Promise.all(
    [...new Set(keys.flat())].map((key) =>
      writeFile(join(f.directory, 'media', key), source),
    ),
  );
  for (const [i, name] of ['Wave Two Ring', 'Wave Two Pendant'].entries()) {
    await f.prisma.product.create({
      data: {
        categoryId: f.category.id,
        status: 'ACTIVE',
        metalCategory: 'SILVER',
        fulfilmentType: 'READY_TO_SHIP',
        name,
        slug: `wave-two-${i}`,
        description: 'Disposable performance fixture',
        makingChargeRule: { create: { method: 'PER_GRAM', chargeValue: 12 } },
        variants: {
          create: [0, 1].map((j) => ({
            sku: `W2-PERF-${i}-${j}`,
            isDefault: j === 0,
            weightUnit: 'GRAM',
            netMetalWeight: 2,
            pricing: {
              create: { pricingMode: 'FIXED', fixedSellingPrice: 2345 + j },
            },
            inventory: {
              create: {
                quantityOnHand: 2,
                movements: {
                  create: {
                    movementType: 'STOCK_IN',
                    quantity: 2,
                    quantityBefore: 0,
                    quantityAfter: 2,
                    actorStaffId: f.user.id,
                  },
                },
              },
            },
          })),
        },
        media: {
          create: keys[i].map((key, j) => ({
            mediaType: 'IMAGE',
            mediaUrl: `/media/${key}`,
            altText: `${name} ${j + 1}`,
            isPrimary: j === 0,
            displayOrder: j,
          })),
        },
      },
    });
  }
  return {
    bytes: source.length,
    width,
    height,
    kind: process.env.CATALOGUE_IMAGE_PATH ? 'local photograph' : 'synthetic',
  };
}

async function verifyMediaLifecycle(context) {
  const product = await f.prisma.product.findUniqueOrThrow({
    where: { slug: 'wave-two-0' },
    include: { media: true },
  });
  const primary = product.media.find((item) => item.isPrimary);
  assert.ok(primary);
  const read = (path) =>
    context.request.get(`${origin}${path}?w=640`, {
      headers: { Accept: 'image/webp' },
    });
  const route = `/admin/catalogue/products/${product.id}`;
  const pair = await staff(f);
  const primed = await read(primary.mediaUrl);
  assert.equal(primed.status(), 200);
  assert.match(primed.headers()['cache-control'], /no-store/);
  await good(f, `${route}/media/${primary.id}`, { method: 'DELETE', pair });
  const withdrawn = await read(primary.mediaUrl);
  assert.equal(withdrawn.status(), 404);

  const form = new FormData();
  form.set(
    'file',
    new Blob([await fixturePhoto()], { type: 'image/png' }),
    'replacement.png',
  );
  form.set('altText', 'Replacement photograph');
  form.set('displayOrder', '0');
  form.set('isPrimary', 'true');
  const uploaded = await fetch(`${f.api}${route}/media/upload`, {
    method: 'POST',
    headers: { authorization: `Bearer ${pair.accessToken}` },
    body: form,
  });
  assert.equal(uploaded.status, 201);
  const replacement = (await uploaded.json()).mediaUrl;
  assert.notEqual(replacement, primary.mediaUrl);
  const identity = await good(f, '/catalogue/products/wave-two-0/identity');
  assert.equal(
    identity.media.find((item) => item.isPrimary)?.mediaUrl,
    replacement,
  );
  const published = await read(replacement);
  assert.equal(published.status(), 200);
  assert.match(published.headers()['cache-control'], /no-store/);
  await good(f, `${route}/archive`, { method: 'POST', pair });
  const archived = await read(replacement);
  assert.equal(archived.status(), 404);
  assert.equal((await read(primary.mediaUrl)).status(), 404);

  return {
    initial: primed.status(),
    withdrawn: withdrawn.status(),
    replacement: published.status(),
    archived: archived.status(),
  };
}

function observePage() {
  window.catalogueBench = {};
  let click;
  const metrics = window.catalogueBench;
  const productPath = '/products/wave-two-0';
  const clickKey = 'catalogue-benchmark-product-click';
  metrics.shifts = [];
  metrics.longTasks = [];
  new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries())
      metrics.longTasks.push({ startTime, duration });
  }).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((list) => {
    const lcp = list.getEntries().at(-1);
    metrics.lcp = {
      ms: lcp.startTime,
      element: lcp.element?.tagName,
      className: lcp.element?.className,
    };
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  let firstShift,
    lastShift,
    windowShift = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const sources = entry.sources.map(
        ({ node, previousRect, currentRect }) => {
          const element = node instanceof Element ? node : node?.parentElement;
          const label = (part) =>
            part.id
              ? `#${part.id}`
              : [part.localName, ...part.classList].join('.');
          return {
            element:
              element &&
              [element.parentElement, element]
                .filter(Boolean)
                .map(label)
                .join(' > '),
            from: [
              previousRect.x,
              previousRect.y,
              previousRect.width,
              previousRect.height,
            ],
            to: [
              currentRect.x,
              currentRect.y,
              currentRect.width,
              currentRect.height,
            ],
          };
        },
      );
      metrics.shifts.push({
        ms: entry.startTime,
        score: entry.value,
        afterClick: click !== undefined && entry.startTime >= click,
        hadRecentInput: entry.hadRecentInput,
        sources,
      });
      if (entry.hadRecentInput) continue;
      if (
        firstShift === undefined ||
        entry.startTime - lastShift >= 1000 ||
        entry.startTime - firstShift >= 5000
      ) {
        firstShift = entry.startTime;
        windowShift = 0;
      }
      lastShift = entry.startTime;
      windowShift += entry.value;
      metrics.cls = Math.max(metrics.cls ?? 0, windowShift);
    }
  }).observe({ type: 'layout-shift', buffered: true });
  const startProbe = (clickedAt, mode) => {
    click = clickedAt - performance.timeOrigin;
    metrics.clickMs = click;
    metrics.navigationMode = mode;
    const visible = (element) => element?.getClientRects().length > 0;
    const detect = () => {
      const elapsed = performance.now() - click;
      const title = document.querySelector('#product-title');
      const image = document.querySelector('.detail-photo img');
      if (visible(title)) metrics.titleMs ??= elapsed;
      if (
        visible(image) &&
        image.complete &&
        image.naturalWidth &&
        !metrics.imageProbe
      ) {
        metrics.imageProbe = true;
        const decodeStart = performance.now();
        void image
          .decode()
          .then(() => {
            metrics.decodeWaitMs = performance.now() - decodeStart;
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                metrics.imageFrameMs = performance.now() - click;
              }),
            );
          })
          .catch(() => {
            delete metrics.imageProbe;
          });
      }
      if (visible(document.querySelector('.thumbnails button')))
        metrics.galleryMarkupMs ??= elapsed;
      if (visible(document.querySelector('.variant-field select:enabled')))
        metrics.variantMs ??= elapsed;
      if (visible(document.querySelector('.product-add button:enabled')))
        metrics.buyMs ??= elapsed;
      const form = document.querySelector('.product-add');
      const props =
        form &&
        Object.keys(form).find((key) => key.startsWith('__reactProps$'));
      if (
        props &&
        typeof form[props]?.onSubmit === 'function' &&
        metrics.buyMs !== undefined
      )
        metrics.buyHydratedMs ??= elapsed;
      if (
        elapsed < 15000 &&
        ![
          'titleMs',
          'imageFrameMs',
          'galleryMarkupMs',
          'variantMs',
          'buyMs',
          'buyHydratedMs',
        ].every((key) => key in metrics)
      )
        requestAnimationFrame(detect);
    };
    requestAnimationFrame(detect);
  };
  if (location.pathname === productPath) {
    const previous = JSON.parse(sessionStorage.getItem(clickKey) ?? 'null');
    if (previous) {
      metrics.listingCls = previous.cls;
      metrics.listingShifts = previous.shifts;
      metrics.linkHydrated = previous.linkHydrated;
      startProbe(previous.clickedAt, 'document');
    }
  }
  document.addEventListener(
    'click',
    (event) => {
      const anchor = event.target.closest(`a[href="${productPath}"]`);
      if (!anchor) return;
      const clickedAt = performance.timeOrigin + performance.now();
      const linkHydrated = Object.keys(anchor).some((key) =>
        key.startsWith('__reactFiber$'),
      );
      metrics.linkHydrated = linkHydrated;
      metrics.listingCls = metrics.cls ?? 0;
      sessionStorage.setItem(
        clickKey,
        JSON.stringify({
          clickedAt,
          linkHydrated,
          cls: metrics.listingCls,
          shifts: metrics.shifts,
        }),
      );
      startProbe(clickedAt, 'client');
    },
    true,
  );
}

const profiles = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  mobile: devices['Pixel 7'],
  throttled: devices['Pixel 7'],
};
const profileFilter = process.env.CATALOGUE_BROWSER_PROFILE?.split(',');
for (const profile of profileFilter ?? [])
  assert.ok(Object.hasOwn(profiles, profile), 'Unknown browser profile');
const navigationModes =
  process.env.CATALOGUE_COMPARE_NAVIGATION === 'true'
    ? ['natural', 'client-ready', 'document']
    : ['natural'];
const detailPath = '/products/wave-two-0';

async function observeBrowserTransport(context, page) {
  const cdp = await context.newCDPSession(page);
  const requests = new Map();
  await cdp.send('Network.enable');
  await cdp.send('Performance.enable');
  cdp.on(
    'Network.requestWillBeSent',
    ({ requestId, request, wallTime, timestamp, type }) => {
      const url = new URL(request.url);
      if (url.pathname !== detailPath) return;
      requests.set(requestId, {
        start: wallTime * 1000,
        timestamp,
        type,
        rsc: url.searchParams.has('_rsc'),
        prefetch: Object.keys(request.headers).some((name) =>
          /^next-router-(segment-)?prefetch$/i.test(name),
        ),
      });
    },
  );
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    const entry = requests.get(requestId);
    if (!entry) return;
    entry.timing = response.timing;
    entry.status = response.status;
  });
  cdp.on(
    'Network.loadingFinished',
    ({ requestId, timestamp, encodedDataLength }) => {
      const entry = requests.get(requestId);
      if (!entry) return;
      entry.duration = (timestamp - entry.timestamp) * 1000;
      entry.encodedDataLength = encodedDataLength;
    },
  );
  const cpu = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(
      metrics
        .filter(({ name }) =>
          ['ScriptDuration', 'TaskDuration', 'LayoutDuration'].includes(name),
        )
        .map(({ name, value }) => [name, value * 1000]),
    );
  };
  return { cdp, requests, cpu };
}
const percentile = (rows, key, q) => {
  const ordered = rows
    .map((row) => row[key])
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return ordered.length
    ? +ordered[Math.ceil(ordered.length * q) - 1].toFixed(2)
    : null;
};

let child, browser;
try {
  const source = await seed();
  child = spawn(
    process.execPath,
    [
      'node_modules/next/dist/bin/next',
      'start',
      '--hostname',
      '127.0.0.1',
      '--port',
      String(port),
    ],
    {
      cwd: resolve(directory),
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: '1',
        API_URL: f.api,
        APP_ORIGIN: secureOrigin,
        SESSION_DIRECTORY: join(f.directory, 'sessions'),
        SESSION_SECRET: 'disposable-test-secret-at-least-32-characters',
      },
    },
  );
  const deadline = Date.now() + 45000;
  while (
    !(await fetch(nextOrigin + '/products', {
      signal: AbortSignal.timeout(2500),
    })
      .then((response) => {
        void response.body?.cancel();
        return response.ok;
      })
      .catch(() => false))
  ) {
    assert.ok(
      Date.now() < deadline && child.exitCode === null,
      'Production storefront did not start',
    );
    await pause(250);
  }
  browser = await chromium.launch({
    executablePath:
      process.env.CATALOGUE_BROWSER_PATH ??
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    args: ['--disable-background-networking'],
  });
  const results = {};
  const interactionChecks = {};
  const photographChecks = {};
  let mediaLifecycle;
  for (const [profile, options] of Object.entries(profiles)) {
    if (profileFilter && !profileFilter.includes(profile)) continue;
    const rows = { cold: [], warm: [] };
    for (let i = 0; i < repeats; i++) {
      const context = await browser.newContext({
        ...options,
        ignoreHTTPSErrors: true,
      });
      try {
        const page = await context.newPage();
        const { cdp, requests, cpu } = await observeBrowserTransport(
          context,
          page,
        );
        const requestedNavigation = navigationModes[i % navigationModes.length];
        if (profile === 'throttled') {
          await cdp.send('Network.emulateNetworkConditions', {
            offline: false,
            latency: 150,
            downloadThroughput: 200000,
            uploadThroughput: 93750,
          });
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        }
        await page.addInitScript(observePage);
        for (const temperature of ['cold', 'warm']) {
          const trialStart = now();
          const shoppers = shopperLoads[i % shopperLoads.length];
          const failedRequests = [];
          const recordFailure = (request) => {
            if (request.failure()?.errorText !== 'net::ERR_ABORTED')
              failedRequests.push({
                url: request.url(),
                error: request.failure()?.errorText,
              });
          };
          const imageResponses = new Map();
          const onResponse = (response) => {
            if (response.request().resourceType() === 'image')
              imageResponses.set(response.url(), response);
            const anonymousSession =
              response.status() === 401 &&
              new URL(response.url()).pathname === '/api/account/auth/session';
            if (response.status() >= 400 && !anonymousSession)
              failedRequests.push({
                url: response.url(),
                status: response.status(),
              });
          };
          page.on('requestfailed', recordFailure);
          page.on('response', onResponse);
          try {
            backendCalls = [];
            proxyRequests = [];
            requests.clear();
            if (renderCapacity) {
              const clients = await Promise.all(
                Array.from({ length: benchmarkPool.options.max }, () =>
                  benchmarkPool.connect(),
                ),
              );
              for (const client of clients) client.release();
            }
            await page.goto(origin + '/products', {
              waitUntil: 'domcontentloaded',
            });
            const link = page.getByRole('link', {
              name: 'View Wave Two Ring',
              exact: true,
            });
            await link.waitFor({ timeout: 15000 });
            const grid = await page.evaluate(() => ({
              timeOrigin: performance.timeOrigin,
              ms: performance.now(),
              ttfbMs:
                performance.getEntriesByType('navigation')[0].responseStart,
              fcpMs: performance.getEntriesByName('first-contentful-paint')[0]
                ?.startTime,
            }));
            await pause(250);
            if (requestedNavigation === 'client-ready') {
              await page.waitForFunction(
                (path) =>
                  Array.from(document.links).some(
                    (anchor) =>
                      anchor.pathname === path &&
                      anchor.classList.contains('product-photo') &&
                      Object.keys(anchor).some((key) =>
                        key.startsWith('__reactFiber$'),
                      ),
                  ),
                detailPath,
              );
            }
            if (requestedNavigation === 'document') {
              // Keep native same-tab navigation and suppress React's delegated Link handler.
              await link.evaluate((anchor) =>
                anchor.addEventListener(
                  'click',
                  (event) => event.stopPropagation(),
                  { once: true },
                ),
              );
            }
            const beforeClick = backendCalls.map(({ path }) => path);
            const cpuBeforeClick = await cpu();
            if (renderCapacity) background = { shoppers };
            await link.click({ timeout: 15000 });
            await page.waitForFunction(
              () =>
                window.catalogueBench.imageFrameMs &&
                window.catalogueBench.buyMs &&
                window.catalogueBench.buyHydratedMs,
              undefined,
              { timeout: 15000 },
            );
            const metrics = await page.evaluate((listing) => {
              const entries = performance.getEntriesByType('resource');
              const image = document.querySelector('.detail-photo img');
              const hero = entries.find(
                (entry) => entry.name === image.currentSrc,
              );
              const detailResources = entries.filter(
                (resource) =>
                  performance.timeOrigin !== listing.timeOrigin ||
                  resource.startTime >= listing.ms,
              );
              const renderBoundary = document.querySelector('.detail-copy');
              return {
                ...window.catalogueBench,
                ttfbMs: listing.ttfbMs,
                cls: Math.max(
                  window.catalogueBench.listingCls ?? 0,
                  window.catalogueBench.cls ?? 0,
                ),
                fcpMs: listing.fcpMs,
                jsBytes: entries
                  .filter((resource) => resource.initiatorType === 'script')
                  .reduce((sum, resource) => sum + resource.transferSize, 0),
                rscBytes: detailResources
                  .filter((resource) =>
                    new URL(resource.name).searchParams.has('_rsc'),
                  )
                  .reduce((sum, resource) => sum + resource.transferSize, 0),
                imageBytes: hero?.encodedBodySize,
                imageTransfer: hero?.transferSize,
                imageRequestMs: hero?.duration,
                renderedWidth: image.getBoundingClientRect().width,
                dpr: window.devicePixelRatio,
                naturalWidth: image.naturalWidth,
                url: image.currentSrc,
                timeOrigin: performance.timeOrigin,
                sizes: image.sizes,
                imageStartMs: hero?.startTime,
                imageHeadersMs: hero?.responseStart,
                imageEndMs: hero?.responseEnd,
                imageInitiator: hero?.initiatorType,
                imageFetchStart: hero?.fetchStart,
                imageBrowserRequestStart: hero?.requestStart,
                document: performance
                  .getEntriesByType('navigation')
                  .map((entry) => entry.toJSON())[0],
                layout: {
                  gallery: getComputedStyle(image.parentElement).aspectRatio,
                  headerHeight:
                    document.querySelector('.site-header')?.offsetHeight,
                  detailCopyHeight: renderBoundary?.offsetHeight,
                  fontStatus: document.fonts.status,
                },
                rsc: detailResources
                  .filter((resource) =>
                    new URL(resource.name).searchParams.has('_rsc'),
                  )
                  .map(
                    ({
                      startTime,
                      responseStart,
                      responseEnd,
                      transferSize,
                    }) => ({
                      startTime,
                      responseStart,
                      responseEnd,
                      transferSize,
                    }),
                  ),
              };
            }, grid);
            const cpuAfterJourney = await cpu();
            const backgroundStatuses = await background?.promise;
            if (
              process.env.CATALOGUE_IMAGE_PATH &&
              !photographChecks[profile]
            ) {
              const response = imageResponses.get(metrics.url);
              if (response?.ok()) {
                const photo = await response.body();
                const { width, height, format } = await sharp(photo).metadata();
                const file = join(
                  dirname(output),
                  `photograph-${profile}.${format}`,
                );
                await writeFile(file, photo);
                photographChecks[profile] = {
                  width,
                  height,
                  format,
                  bytes: photo.length,
                  file,
                };
              }
            }
            rows[temperature].push({
              ...metrics,
              requestedNavigation,
              shoppers,
              backgroundStatuses,
              cpuBeforeClick,
              cpuAfterJourney,
              browserDetailRequests: [...requests.values()],
              proxyDetailRequests: proxyRequests.slice(),
              gridMs: grid.ms,
              headers: imageResponses.get(metrics.url)?.headers(),
              beforeClick,
              afterClick: backendCalls
                .slice(beforeClick.length)
                .map(({ path }) => path),
              backendTimings: backendCalls.slice(),
              poolEvents: poolEvents.filter(({ start }) => start >= trialStart),
              failedRequests,
            });
            if (
              process.env.CATALOGUE_INTERACTION_CHECKS === 'true' &&
              i === 0 &&
              temperature === 'warm'
            ) {
              try {
                const prior = backendCalls.length;
                await page
                  .getByLabel('Choose a variant')
                  .selectOption({ index: 1 });
                await page.waitForFunction(
                  () =>
                    document
                      .querySelector('[data-testid="product-price"]')
                      ?.textContent?.trim() === '₹2,346.00',
                );
                await page
                  .getByRole('button', {
                    name: 'View image 2: Wave Two Ring 2',
                  })
                  .click();
                const photo = page
                  .locator('.detail-photo')
                  .getByRole('img', { name: 'Wave Two Ring 2', exact: true });
                assert.ok(
                  await photo.evaluate(async (node) => {
                    await node.decode();
                    return node.naturalWidth;
                  }),
                );
                assert.equal(
                  backendCalls
                    .slice(prior)
                    .filter(({ path }) => path.includes('/wave-two-0')).length,
                  0,
                );
                interactionChecks[profile] = {
                  variantPrice: '2346.00',
                  secondPhotoDecoded: true,
                  extraDetailReads: 0,
                };
              } catch (error) {
                interactionChecks[profile] = {
                  error: String(error).split('\n')[0],
                };
              }
            }
          } catch (error) {
            if (!rows[temperature].some((sample) => sample.error)) {
              console.warn(profile, temperature, String(error).split('\n')[0]);
            }
            const partial = await page
              .evaluate(() => ({
                ...window.catalogueBench,
                timeOrigin: performance.timeOrigin,
              }))
              .catch(() => ({}));
            rows[temperature].push({
              ...partial,
              requestedNavigation,
              shoppers,
              backgroundStatuses: await background?.promise,
              browserDetailRequests: [...requests.values()],
              proxyDetailRequests: proxyRequests.slice(),
              error: String(error).split('\n')[0],
              backendTimings: backendCalls.slice(),
              poolEvents: poolEvents.filter(({ start }) => start >= trialStart),
              failedRequests,
            });
          } finally {
            background = undefined;
            page.off('requestfailed', recordFailure);
            page.off('response', onResponse);
          }
        }
      } finally {
        await context.close();
      }
    }
    results[profile] = Object.fromEntries(
      Object.entries(rows).map(([temperature, samples]) => [
        temperature,
        {
          errors: samples.filter((sample) => sample.error).length,
          metrics: Object.fromEntries(
            [
              'titleMs',
              'imageFrameMs',
              'galleryMarkupMs',
              'variantMs',
              'buyMs',
              'decodeWaitMs',
              'gridMs',
              'ttfbMs',
              'fcpMs',
              'cls',
              'listingCls',
              'jsBytes',
              'rscBytes',
              'imageBytes',
              'imageTransfer',
              'imageRequestMs',
              'renderedWidth',
            ].map((key) => [
              key,
              {
                p50: percentile(samples, key, 0.5),
                p75: percentile(samples, key, 0.75),
                p95: percentile(samples, key, 0.95),
              },
            ]),
          ),
          samples,
        },
      ]),
    );
    await writeFile(
      output,
      JSON.stringify(
        {
          source,
          repeats,
          browserVersion: browser.version(),
          results,
          interactionChecks,
          photographChecks,
        },
        null,
        2,
      ),
    );
    console.log(
      profile,
      Object.fromEntries(
        Object.entries(results[profile]).map(([temperature, data]) => [
          temperature,
          data.errors,
        ]),
      ),
    );
  }
  if (process.env.CATALOGUE_VERIFY_MEDIA_LIFECYCLE === 'true') {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      mediaLifecycle = await verifyMediaLifecycle(context);
    } finally {
      await context.close();
    }
    await writeFile(
      output,
      JSON.stringify(
        {
          source,
          repeats,
          browserVersion: browser.version(),
          results,
          interactionChecks,
          photographChecks,
          mediaLifecycle,
        },
        null,
        2,
      ),
    );
  }
} finally {
  await browser?.close();
  child?.kill();
  proxy.close();
  await f.close();
}
