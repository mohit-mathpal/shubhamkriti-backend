import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { integrationEnvironment } from '../browser/infrastructure.mjs';
import {
  PricingService,
  productPriceInputSelect,
  variantPriceInputSelect,
} from '../dist/features/pricing/pricing.service.js';

const target = new URL(process.env.TEST_POSTGRES_ADMIN_URL);
assert.equal(process.env.TEST_DATABASE_DISPOSABLE, 'true');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname));
const output = process.argv[2];
assert.ok(output, 'Specify a JSON evidence file');
const samples = Number(process.env.CATALOGUE_SAMPLES ?? 30);
assert.ok(Number.isInteger(samples) && samples > 0);
const concurrencyOnly = process.env.CATALOGUE_CONCURRENCY_ONLY === 'true';
const latency = Number(process.env.CATALOGUE_SQL_DELAY_MS ?? 0);
assert.ok(Number.isFinite(latency) && latency >= 0);
const metals = ['GOLD_9K', 'GOLD_18K', 'GOLD_22K', 'GOLD_24K', 'SILVER'];
const cloud = 'wave2-fixture';
let pool, trace;
const concurrentTrace = new AsyncLocalStorage();
let collectConcurrent = false;
let concurrencyTrace = [];

function observePool(value) {
  pool = value;
  const connect = pool.connect.bind(pool);
  pool.connect = function (callback) {
    const sample = concurrentTrace.getStore() ?? trace;
    if (callback || !sample) return connect(callback);
    const started = performance.now();
    const idle = pool.idleCount;
    const total = pool.totalCount;
    const waiting = pool.waitingCount;
    const kind =
      waiting > 0 || (!idle && total >= pool.options.max)
        ? 'queued'
        : idle
          ? 'reused'
          : 'new';
    return connect().then((client) => {
      const ms = performance.now() - started;
      sample.poolMs += ms;
      sample.acquisitions?.push({ kind, total, idle, waiting, ms });
      return client;
    });
  };
  pool.on('connect', (client) => {
    const query = client.query.bind(client);
    client.query = function (...args) {
      const sample = concurrentTrace.getStore() ?? trace;
      if (!sample || args[1] instanceof Function || args[2] instanceof Function)
        return query(...args);
      const started = performance.now();
      const sql = typeof args[0] === 'string' ? args[0] : args[0].text;
      const values = typeof args[0] === 'string' ? args[1] : args[0].values;
      const run = async () => {
        try {
          if (latency)
            await new Promise((resolve) => setTimeout(resolve, latency));
          return await query(...args);
        } finally {
          sample.statements.push({
            sql,
            values,
            started,
            ms: performance.now() - started,
          });
        }
      };
      return run();
    };
  });
}

function sqlStage(sql) {
  if (/^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)/i.test(sql))
    return 'transactionControl';
  if (sql.includes('"MetalRate"')) return 'rates';
  if (
    /"(VariantPricing|VariantPriceComponent|ProductMakingChargeRule)"/.test(sql)
  )
    return 'pricingInputs';
  if (sql.includes('COUNT(')) return 'count';
  return /FROM "public"\."Product"/.test(sql) ? 'products' : 'relations';
}

const countStats = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const quantile = (p) => +sorted[Math.ceil(sorted.length * p) - 1].toFixed(3);
  return { p50: quantile(0.5), p75: quantile(0.75), p95: quantile(0.95) };
};

async function measureConcurrency(api, runs, mode) {
  const records = [];
  for (let i = 0; i < Math.ceil(samples / runs); i++) {
    records.push(
      ...(await Promise.all(
        Array.from({ length: runs }, async () => {
          const start = performance.now();
          const read = async (suffix) => {
            try {
              const response = await fetch(
                `${api}/catalogue/products/wave2-0${suffix}`,
                {
                  signal: AbortSignal.timeout(30000),
                },
              );
              await response.arrayBuffer();
              return { status: response.status, ms: performance.now() - start };
            } catch (error) {
              return { status: error.name, ms: performance.now() - start };
            }
          };
          let responses;
          if (mode === 'full') responses = [await read('')];
          else if (mode === 'serial') {
            const identity = await read('/identity');
            responses =
              identity.status === 200
                ? [identity, await read('/purchase')]
                : [identity];
          } else
            responses = await Promise.all([
              read('/identity'),
              read('/purchase'),
            ]);
          return {
            ms: performance.now() - start,
            identityAvailableMs: responses[0].ms,
            purchaseAvailableMs: responses.at(-1).ms,
            statuses: responses.map(({ status }) => status),
          };
        }),
      )),
    );
  }
  return records;
}

const f = await integrationEnvironment({
  isolatedPorts: true,
  observePool,
  applications: [],
  configureApp(app) {
    app.use((req, res, next) => {
      if (!collectConcurrent || !req.path.startsWith('/api/v1/catalogue/'))
        return next();
      const sample = {
        path: req.path,
        poolMs: 0,
        acquisitions: [],
        statements: [],
      };
      res.once('finish', () => {
        const begin = sample.statements.find(({ sql }) => /^BEGIN/i.test(sql));
        const end = sample.statements.findLast(({ sql }) =>
          /^(COMMIT|ROLLBACK)/i.test(sql),
        );
        concurrencyTrace.push({
          path: sample.path,
          status: res.statusCode,
          acquisitions: sample.acquisitions,
          queries: sample.statements.length,
          transactionMs:
            begin && end ? end.started + end.ms - begin.started : undefined,
        });
      });
      concurrentTrace.run(sample, next);
    });
  },
  mediaConfiguration: {
    CLOUDINARY_CLOUD_NAME: cloud,
    CLOUDINARY_API_KEY: '100',
    CLOUDINARY_API_SECRET: 'disposable-only',
  },
});
try {
  await mkdir(join(f.directory, 'media'), { recursive: true });
  const localKey = `${'a'.repeat(32)}.png`;
  const png = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: '#c6a053' },
  })
    .png()
    .toBuffer();
  await writeFile(join(f.directory, 'media', localKey), png);
  const now = Date.now();
  for (const [index, metalCategory] of metals.entries()) {
    await f.prisma.metalRate.createMany({
      data: [-86_400_000, -3_600_000, 86_400_000].map((offset, j) => ({
        metalCategory,
        rateAmount: 1000 + index * 1000 + j * 125,
        basisWeight: metalCategory === 'SILVER' ? 1 : 10,
        basisUnit: metalCategory === 'SILVER' ? 'KILOGRAM' : 'GRAM',
        effectiveAt: new Date(now + offset),
      })),
    });
  }
  const variantIds = [];
  for (let i = 0; i < 240; i++) {
    const cohort =
      i < 7 ? 'seven' : i < 19 ? 'twelve' : i < 43 ? 'twentyfour' : 'large';
    const variants = i === 0 ? 2 : i < 7 ? 1 : (i % 4) + 1;
    const product = await f.prisma.product.create({
      data: {
        name: `Wave2 ${cohort} piece ${i}`,
        slug: `wave2-${i}`,
        description: 'Disposable catalogue benchmark product',
        status: 'ACTIVE',
        metalCategory: metals[i % metals.length],
        fulfilmentType: 'BOTH',
        categoryId: f.category.id,
        jewelleryGroups: { connect: { id: f.jewelleryGroup.id } },
        makingChargeRule: {
          create: {
            method: [
              'PER_GRAM',
              'FIXED_PER_PIECE',
              'PERCENTAGE_OF_METAL_VALUE',
            ][i % 3],
            chargeValue: '9.123456',
          },
        },
        variants: {
          create: Array.from({ length: variants }, (_, j) => ({
            sku: `WAVE2-${i}-${j}`,
            isDefault: j === 0,
            netMetalWeight: '2.123456',
            weightUnit: j % 2 ? 'MILLIGRAM' : 'GRAM',
            inventory: {
              create: {
                quantityOnHand: 5,
                movements: {
                  create: {
                    movementType: 'STOCK_IN',
                    quantity: 5,
                    quantityBefore: 0,
                    quantityAfter: 5,
                    actorStaffId: f.user.id,
                  },
                },
              },
            },
            pricing: {
              create:
                (i + j) % 4
                  ? { pricingMode: 'DYNAMIC' }
                  : { pricingMode: 'FIXED', fixedSellingPrice: '1234.565' },
            },
            priceComponents: {
              create: [
                { componentType: 'STONE', name: 'Diamond', amount: '78.1250' },
              ],
            },
          })),
        },
      },
      include: { variants: true },
    });
    variantIds.push(...product.variants.map((variant) => variant.id));
    const cloudId = `shubhamkriti/products/${product.id}/${'b'.repeat(32)}`;
    await f.prisma.productMedia.createMany({
      data: [
        {
          productId: product.id,
          mediaType: 'IMAGE',
          displayOrder: 0,
          isPrimary: true,
          mediaUrl: `/media/${localKey}`,
          altText: 'Fixture local photograph',
        },
        {
          productId: product.id,
          mediaType: 'IMAGE',
          displayOrder: 1,
          mediaUrl: `https://res.cloudinary.com/${cloud}/image/upload/v1/${cloudId}.png`,
          altText: 'Fixture Cloudinary metadata',
          storageProvider: 'cloudinary',
          cloudinaryPublicId: cloudId,
          cloudinaryAssetId: product.id,
          version: 1,
          deliveryType: 'upload',
          width: 1024,
          height: 1024,
          format: 'png',
          byteSize: png.length,
        },
      ],
    });
  }
  const parity = { checked: 0 };
  const pricing = f.app.get(PricingService);
  if (
    !concurrencyOnly &&
    typeof pricing.calculateProjectedVariantPrices === 'function'
  ) {
    await f.prisma.$transaction(
      async (tx) => {
        const ids = variantIds.slice(0, 80);
        const inputs = await tx.productVariant.findMany({
          where: { id: { in: ids } },
          select: {
            id: true,
            ...variantPriceInputSelect,
            product: { select: productPriceInputSelect },
          },
        });
        const batch = await pricing.calculateProjectedVariantPrices(tx, inputs);
        for (const id of ids)
          assert.deepEqual(
            batch.get(id),
            await pricing.calculateVariantPriceInTransaction(tx, id),
          );
        parity.checked = ids.length;
      },
      { isolationLevel: 'RepeatableRead', timeout: 30000 },
    );
  }

  const conditions = {
    seven: 'products?search=seven&limit=12',
    twelve: 'products?search=twelve&limit=12',
    twentyFour: 'products?search=twentyfour&limit=24',
    large: 'products?limit=24&page=5',
    filtered: `products?categoryId=${f.category.id}&jewelleryGroupId=${f.jewelleryGroup.id}&metalFamily=GOLD&search=wave2&sort=name_asc&limit=24`,
    detail: 'products/wave2-0',
    categories: 'categories',
    groups: 'jewellery-groups',
  };
  if ((await fetch(`${f.api}/catalogue/products/wave2-0/identity`)).ok) {
    conditions.identity = 'products/wave2-0/identity';
    conditions.purchase = 'products/wave2-0/purchase';
  }
  const results = {};
  const plans = {};
  let explainClient;
  try {
    for (const [condition, route] of Object.entries(
      concurrencyOnly ? {} : conditions,
    )) {
      const observations = [];
      for (const cache of ['coldConnection', 'warmConnection']) {
        for (let i = 0; i < samples; i++) {
          if (cache === 'coldConnection') {
            // This harness runs requests sequentially against a single idle connection.
            const client = await pool.connect();
            client.release(true);
          }
          const sample = { poolMs: 0, statements: [] };
          trace = sample;
          try {
            const start = performance.now();
            const response = await fetch(`${f.api}/catalogue/${route}`);
            const headersMs = performance.now() - start;
            const body = await response.text();
            const ms = performance.now() - start;
            const groups = Object.groupBy(sample.statements, (row) =>
              sqlStage(row.sql),
            );
            const values = JSON.parse(body);
            assert.equal(
              response.status,
              200,
              `${condition} returned ${response.status}: ${body}`,
            );
            observations.push({
              cache,
              ms,
              headersMs,
              bytes: Buffer.byteLength(body),
              poolMs: sample.poolMs,
              products: values.items?.length,
              variants: values.items?.flatMap((product) => product.variants)
                .length,
              exactCount: values.total,
              queries: sample.statements.length,
              driverSqlMs: sample.statements.reduce((sum, s) => sum + s.ms, 0),
              stages: Object.fromEntries(
                Object.entries(groups).map(([stage, statements]) => [
                  stage,
                  {
                    count: statements.length,
                    ms: statements.reduce((sum, s) => sum + s.ms, 0),
                  },
                ]),
              ),
            });
          } finally {
            trace = undefined;
          }
          if (condition === 'seven' && i === 0 && cache === 'warmConnection') {
            for (const statement of sample.statements) {
              if (!/^\s*SELECT/i.test(statement.sql)) continue;
              const stage = sqlStage(statement.sql);
              const key = `${stage}:${statement.sql.match(/FROM\s+("[^"]+"\.)?"([^"]+)"/i)?.[2] ?? 'query'}`;
              if (plans[key]) continue;
              explainClient ??= await pool.connect();
              const result = await explainClient.query(
                `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${statement.sql}`,
                statement.values,
              );
              plans[key] = result.rows[0]['QUERY PLAN'][0];
            }
            explainClient?.release();
            explainClient = undefined;
          }
        }
      }
      results[condition] = Object.fromEntries(
        Object.entries(Object.groupBy(observations, (item) => item.cache)).map(
          ([cache, items]) => [
            cache,
            {
              samples: items.length,
              errors: 0,
              ...Object.fromEntries(
                ['ms', 'headersMs', 'poolMs', 'queries', 'driverSqlMs'].map(
                  (metric) => [
                    metric,
                    countStats(items.map((item) => item[metric])),
                  ],
                ),
              ),
              bytes: items[0].bytes,
              products: items[0].products,
              variants: items[0].variants,
              exactCount: items[0].exactCount,
              stages: items[0].stages,
            },
          ],
        ),
      );
      console.log(condition, JSON.stringify(results[condition]));
    }
  } finally {
    explainClient?.release();
  }
  let concurrency;
  if (concurrencyOnly || process.env.CATALOGUE_CONCURRENCY === 'true') {
    const [database] = await f.prisma.$queryRaw`
      SELECT current_setting('server_version') AS version,
             current_setting('max_connections')::int AS "maxConnections",
             current_setting('TimeZone') AS timezone,
             (SELECT count(*)::int FROM pg_stat_activity
              WHERE backend_type = 'client backend') AS "clusterConnections"
    `;
    const rtt = [];
    for (let i = 0; i < samples; i++) {
      const client = await pool.connect();
      const started = performance.now();
      try {
        await client.query('SELECT 1');
        rtt.push(performance.now() - started);
      } finally {
        client.release();
      }
    }
    concurrency = {
      database,
      pool: {
        max: pool.options.max,
        idleTimeoutMillis: pool.options.idleTimeoutMillis,
        connectionTimeoutMillis: pool.options.connectionTimeoutMillis ?? 0,
      },
      warmSelectOneMs: countStats(rtt),
      cases: {},
    };
    collectConcurrent = true;
    for (const load of [1, 5, 10, 20]) {
      const modes =
        process.env.CATALOGUE_COMPARE_SERIAL === 'true'
          ? ['full', 'split', 'serial']
          : ['full', 'split'];
      if (load % 10 === 0) modes.reverse();
      for (const mode of modes) {
        if (mode !== 'full' && !conditions.identity) continue;
        if (concurrencyOnly) {
          const clients = await Promise.all(
            Array.from({ length: pool.options.max }, () => pool.connect()),
          );
          for (const client of clients) client.release();
        }
        concurrencyTrace = [];
        const attempts = await measureConcurrency(f.api, load, mode);
        const successful = attempts.filter(({ statuses }) =>
          statuses.every((status) => status === 200),
        );
        const acquisitions = concurrencyTrace.flatMap(
          (entry) => entry.acquisitions,
        );
        const peakObserved = Math.max(
          0,
          ...acquisitions.map(
            ({ total, kind }) => total + Number(kind === 'new'),
          ),
        );
        concurrency.cases[`${mode}-${load}`] = {
          attempts: attempts.length,
          completed: successful.length,
          failedRequests: attempts.flatMap(({ statuses }) =>
            statuses.filter((s) => s !== 200),
          ),
          journeyMs: countStats(successful.map(({ ms }) => ms)),
          identityAvailableMs: countStats(
            successful.map(({ identityAvailableMs }) => identityAvailableMs),
          ),
          purchaseAvailableMs: countStats(
            successful.map(({ purchaseAvailableMs }) => purchaseAvailableMs),
          ),
          totalStatements: concurrencyTrace.reduce(
            (sum, { queries }) => sum + queries,
            0,
          ),
          acquisitionMs: countStats(acquisitions.map(({ ms }) => ms)),
          queriesPerRequest: countStats(
            concurrencyTrace.map(({ queries }) => queries),
          ),
          transactionMs: countStats(
            concurrencyTrace.flatMap(({ transactionMs }) =>
              transactionMs === undefined ? [] : [transactionMs],
            ),
          ),
          peakObserved,
          peakInUse: Math.max(
            0,
            ...acquisitions.map(
              ({ total, idle, kind }) =>
                total - idle + Number(kind !== 'queued'),
            ),
          ),
          peakWaitingBeforeAcquire: Math.max(
            0,
            ...acquisitions.map(({ waiting }) => waiting),
          ),
          acquisition: Object.fromEntries(
            ['new', 'reused', 'queued'].map((kind) => {
              const values = acquisitions
                .filter((item) => item.kind === kind)
                .map(({ ms }) => ms);
              return [kind, { count: values.length, ms: countStats(values) }];
            }),
          ),
          attemptsRaw: attempts,
          requestsRaw: concurrencyTrace,
        };
      }
    }
    collectConcurrent = false;
  }
  await writeFile(
    output,
    JSON.stringify(
      { fixtureSize: 240, latency, parity, results, plans, concurrency },
      null,
      2,
    ),
  );
} finally {
  await f.close();
}
