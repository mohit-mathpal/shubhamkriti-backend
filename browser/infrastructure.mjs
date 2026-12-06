import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, appendFile, writeFile, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../dist/generated/prisma/client.js';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { ValidationPipe } from '@nestjs/common';
import { CatalogueModule } from '../dist/features/catalogue/catalogue.module.js';
import { AdminPricingModule } from '../dist/features/admin-pricing/admin-pricing.module.js';
import { MetalRatesModule } from '../dist/features/metal-rates/metal-rates.module.js';
import { CartModule } from '../dist/features/cart/cart.module.js';
import { CheckoutModule } from '../dist/features/checkout/checkout.module.js';
import { OrdersModule } from '../dist/features/orders/orders.module.js';
import { PaymentsModule } from '../dist/features/payments/payments.module.js';
import { RazorpayService } from '../dist/features/payments/razorpay.service.js';
import { CustomersModule } from '../dist/features/customers/customers.module.js';
import { PrismaService } from '../dist/prisma/prisma.service.js';
import { PasswordService } from '../dist/features/auth/password.service.js';
import { syncRbacDefinitions } from '../dist/features/auth/rbac-seed.js';
import { frontendProcess } from './frontend-process.mjs';

const backendRoot = fileURLToPath(new URL('../', import.meta.url));
const workspace = path.dirname(backendRoot.replace(/[\\/]$/, ''));

export async function integrationEnvironment({ useRuntimeRole = false, isolatedPorts = false, applications = ['admin', 'storefront'], configureApp, observePool, paymentProvider, mediaConfiguration = {} } = {}) {
  const unusedPort = async () => {
    const server = net.createServer();
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
  };
  const adminPort = isolatedPorts ? await unusedPort() : 3101;
  const storePort = isolatedPorts ? await unusedPort() : 3102;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;
  const storeOrigin = `http://127.0.0.1:${storePort}`;
  const raw = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!raw) throw new Error('TEST_POSTGRES_ADMIN_URL is required: disposable loopback PostgreSQL 18 only');
  const url = new URL(raw);
  assert.ok(['postgresql:', 'postgres:'].includes(url.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Remote databases are prohibited');
  const admin = new Client({ connectionString: url.href, connectionTimeoutMillis: Number(process.env.BROWSER_PG_CONNECT_TIMEOUT_MS ?? 3000) });
  await admin.connect();
  const version = await admin.query("SELECT current_setting('server_version_num')::int / 10000 AS version");
  assert.equal(version.rows[0].version, 18);
  const database = `milestone5a_browser_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE DATABASE "${database}"`);
  url.pathname = `/${database}`;
  const directory = await mkdtemp(path.join(tmpdir(), 'milestone5a-browser-'));
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`, DATABASE_URL: url.href, DIRECT_URL: url.href };
  const runtimeUrl = useRuntimeRole ? new URL(process.env.DATABASE_URL) : new URL(url);
  assert.equal(runtimeUrl.hostname, url.hostname);
  assert.equal(runtimeUrl.port, url.port);
  runtimeUrl.pathname = url.pathname;
  const transactions = [];
  // Prisma query events omit adapter-issued BEGIN / SET TRANSACTION. Observe
  // the real pg client without changing its query arguments or return value.
  const pool = new Pool({connectionString:runtimeUrl.href});
  observePool?.(pool);
  pool.on('connect',client=>{
    const query=client.query;
    client.query=function(...args){
      const sql=typeof args[0]==='string'?args[0]:args[0]?.text;
      const entry=sql && /^(BEGIN|COMMIT|ROLLBACK|SET TRANSACTION)|FOR (UPDATE|SHARE)/i.test(sql)
        ? {query:sql,source:'pg',backendPid:client.processID,startedAt:Date.now(),status:'submitted'} : undefined;
      if(entry) transactions.push(entry);
      const result=Reflect.apply(query,this,args);
      if(entry && result?.then) void result.then(()=>{entry.status='completed';entry.durationMs=Date.now()-entry.startedAt;},error=>{entry.status='failed';entry.errorCode=error.code;});
      return result;
    };
  });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool,{disposeExternalPool:true}), transactionOptions: { maxWait: 10000, timeout: 15000 } });
  let app;
  const children = [];
  const close = async () => {
    for (const server of children) await server.close();
    if (app) await app.close();
    await prisma.$disconnect();
    await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    await admin.end();
    // Only our own mkdtemp directory; no project or user paths are recursively removed.
    const resolvedDirectory = path.resolve(directory);
    assert.equal(path.dirname(resolvedDirectory), path.resolve(tmpdir()));
    assert.ok(path.basename(resolvedDirectory).startsWith('milestone5a-browser-'));
    await rm(resolvedDirectory, { recursive: true, force: true });
  };
  try {
    if (process.env.BROWSER_SQL_MIGRATIONS === 'true') {
      const migrationClient = new Client({ connectionString: url.href });
      await migrationClient.connect();
      try {
        const root = new URL('../prisma/migrations/', import.meta.url);
        const migrations = (await readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort();
        for (const migration of migrations) {
          let sql = await readFile(new URL(migration + '/migration.sql', root), 'utf8');
          // Local diagnostic fixtures can omit Customer search indexes when the
          // host blocks pg_trgm.dll. This mode gives no migration or index evidence.
          if (process.env.BROWSER_SQL_WITHOUT_CUSTOMER_TRGM === 'true' &&
              migration === '20261201000000_customer_identity') {
            assert.equal(process.env.TEST_DATABASE_DISPOSABLE, 'true');
            const indexStatements = /^(?:CREATE EXTENSION IF NOT EXISTS pg_trgm;|CREATE INDEX "Customer_(?:firstName|lastName|email|phone)_search_idx" ON "Customer" USING GIN \("(?:firstName|lastName|email|phone)" gin_trgm_ops\);)\r?$/gm;
            assert.equal([...sql.matchAll(indexStatements)].length, 5);
            sql = sql.replace(indexStatements, '');
          }
          await migrationClient.query(sql);
        }
      } finally { await migrationClient.end(); }
    } else execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], { cwd: backendRoot, env, stdio: 'pipe', windowsHide: true, timeout: Number(process.env.BROWSER_MIGRATION_TIMEOUT_MS || 90000) });
    if (useRuntimeRole) {
      assert.equal(runtimeUrl.username, 'acceptance_runtime');
      const owner = new Client({ connectionString: url.href });
      await owner.connect();
      try {
        await owner.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
        await owner.query('GRANT USAGE ON SCHEMA public TO acceptance_runtime');
        await owner.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO acceptance_runtime');
        await owner.query('GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO acceptance_runtime');
        const metadata = await owner.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present");
        if (metadata.rows[0].present) await owner.query('REVOKE ALL ON TABLE _prisma_migrations FROM acceptance_runtime');
        await owner.query('REVOKE DELETE ON TABLE "Product" FROM acceptance_runtime');
        for (const table of ['MetalRate', 'ProductStatusHistory', 'InventoryMovement', 'AuthAuditEvent']) await owner.query(`REVOKE UPDATE,DELETE ON TABLE "${table}" FROM acceptance_runtime`);
      } finally { await owner.end(); }
      const runtimeIdentity = await prisma.$queryRaw`SELECT current_user AS username, r.rolsuper, r.rolcreatedb, r.rolcreaterole FROM pg_roles r WHERE r.rolname=current_user`;
      assert.deepEqual(runtimeIdentity, [{ username: 'acceptance_runtime', rolsuper: false, rolcreatedb: false, rolcreaterole: false }]);
    }
    const builder = Test.createTestingModule({ imports: [
      ScheduleModule.forRoot(),
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, ignoreEnvVars: true, load: [() => ({
        NODE_ENV: 'test', CORS_ORIGINS: `${adminOrigin},${storeOrigin}`,
        JWT_ACCESS_SECRET: 'browser-integration-secret-not-for-runtime-00001',
        JWT_ISSUER: 'milestone5a-browser', JWT_AUDIENCE: 'milestone5a-browser',
        AUTH_HASH_PEPPER: 'browser-integration-pepper-not-for-runtime-00001',
        ACCESS_TOKEN_TTL_SECONDS: 60, REFRESH_TOKEN_TTL_DAYS: 1,
        ARGON2_MEMORY_COST_KIB: 8192, ARGON2_TIME_COST: 2, ARGON2_PARALLELISM: 1,
        ADMIN_LOGIN_WINDOW_SECONDS: 900, ADMIN_LOGIN_MAX_ATTEMPTS: 10,
        OTP_DELIVERY_ADAPTER: 'development', PASSWORD_RESET_DELIVERY_ADAPTER: 'development',
        PASSWORD_RESET_TTL_SECONDS: 900, OTP_TTL_SECONDS: 300, OTP_RESEND_COOLDOWN_SECONDS: 60,
        OTP_MAX_ATTEMPTS: 5, OTP_MAX_SENDS_PER_PHONE_HOUR: 5, OTP_MAX_SENDS_PER_IP_HOUR: 20, OTP_LENGTH: 6,
        REGISTRATION_GRANT_TTL_SECONDS: 600,
        MEDIA_STORAGE_PROVIDER: 'local', MEDIA_STORAGE_ROOT: path.join(directory, 'media'),
        CART_TTL_DAYS: 30, CART_MAX_ITEM_QUANTITY: 10,
        CHECKOUT_RESERVATION_TTL_MINUTES: 15, CHECKOUT_PRICE_ACKNOWLEDGEMENT_TTL_MINUTES: 15,
        INVENTORY_RESERVATION_EXPIRY_ENABLED: false, CART_CLEANUP_ENABLED: false, ORDER_EXPIRY_ENABLED: false,
        ...mediaConfiguration,
      })] }), CatalogueModule, AdminPricingModule, MetalRatesModule, CartModule, CheckoutModule, OrdersModule, CustomersModule, ...(paymentProvider ? [PaymentsModule] : []),
    ] }).overrideProvider(PrismaService).useValue(prisma);
    if (paymentProvider) builder.overrideProvider(RazorpayService).useValue(paymentProvider);
    const module = await builder.compile();
    app = module.createNestApplication();
    if (configureApp) configureApp(app);
    app.useLogger(false);
    if (process.env.BROWSER_EVIDENCE_DIR) {
      await mkdir(process.env.BROWSER_EVIDENCE_DIR,{recursive:true});
      // Preserve exception classifications without logging SQL, credentials,
      // recovery tokens or request bodies from the disposable environment.
      app.useLogger({ log() {}, warn() {}, error(error) {
        void appendFile(path.join(process.env.BROWSER_EVIDENCE_DIR,'backend-errors.jsonl'),JSON.stringify({
          at:Date.now(), type:error?.constructor?.name, code:error?.code,
          driverKind:error?.meta?.driverAdapterError?.cause?.kind,
          sqlState:error?.meta?.driverAdapterError?.cause?.code,
        })+'\n');
      } });
      app.use((request,response,next)=>{
        const started=Date.now();
        const safePath = request.url.split('?')[0];
        void appendFile(path.join(process.env.BROWSER_EVIDENCE_DIR,'backend-http.jsonl'),JSON.stringify({event:'request',at:started,method:request.method,path:safePath})+'\n');
        response.on('finish',()=>{void appendFile(path.join(process.env.BROWSER_EVIDENCE_DIR,'backend-http.jsonl'),JSON.stringify({event:'response',at:Date.now(),durationMs:Date.now()-started,method:request.method,path:safePath,status:response.statusCode})+'\n');});
        next();
      });
    }
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, transformOptions: { enableImplicitConversion: true } }));
    await app.listen(isolatedPorts ? 0 : 3100, '127.0.0.1');
    const api = `${await app.getUrl()}/api/v1`;
    if (process.env.BROWSER_EVIDENCE_DIR) await writeFile(path.join(process.env.BROWSER_EVIDENCE_DIR,'services.json'),JSON.stringify({
      backend:api,admin:adminOrigin,storefront:storeOrigin,database,
      databaseTarget:'disposable loopback PostgreSQL 18',media:mediaConfiguration.MEDIA_STORAGE_PROVIDER??'local',
    },null,2));
    await syncRbacDefinitions(prisma);
    const role = await prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const password = 'Milestone5A-Test!234';
    const user = await prisma.adminUser.create({ data: {
      email: 'browser@milestone5a.test', name: 'Browser integration tester',
      passwordHash: await module.get(PasswordService).hash(password),
      roles: { create: { roleId: role.id } },
    } });
    const category = await prisma.category.create({ data: { name: 'Browser Rings', slug: 'browser-rings' } });
    const jewelleryGroup = await prisma.jewelleryGroup.create({ data: { name: 'Browser Pieces', slug: 'browser-pieces', status: 'ACTIVE' } });
    const running = new Map();
    const launch = async (application, port, overrides = {}) => {
      // Local HTTP exercises development cookies; production builds are a separate gate.
      const server = await frontendProcess(application, port, { ...env,
          NODE_ENV: 'development',
          API_URL: api, API_BASE_URL: api,
          APP_ORIGIN: `http://127.0.0.1:${port}`, SESSION_DIRECTORY: path.join(directory, 'sessions'),
          SESSION_SECRET: 'browser-session-encryption-secret-000000000000000000000000',
          NEXT_PUBLIC_MEDIA_CLOUD_NAME: mediaConfiguration.CLOUDINARY_CLOUD_NAME ?? '',
          ...overrides,
      });
      children.push(server);
      running.set(application, server);
      return server;
    };
    assert.ok(applications.every(application => ['admin', 'storefront'].includes(application)));
    const launched = await Promise.allSettled(applications.map(application => launch(application, application === 'admin' ? adminPort : storePort)));
    const failure = launched.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    await mkdir(path.join(workspace, '.tmp', 'milestone5a-verification'), { recursive: true });
    const restartFrontend = async (application, overrides = {}) => {
      assert.ok(applications.includes(application));
      await running.get(application).close();
      const port = application === 'admin' ? adminPort : storePort;
      // Windows process-tree termination can return before listening sockets
      // are released. Never start a replacement until the owned port is free.
      const deadline = Date.now() + 15000;
      for (;;) {
        const probe = net.createServer();
        const free = await new Promise(resolve => {
          probe.once('error', () => resolve(false));
          probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
        });
        if (free) break;
        if (Date.now() >= deadline) throw new Error('Previous frontend has not released its test port');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return launch(application, port, overrides);
    };
    if (process.env.BROWSER_WARM_STOREFRONT === 'true' && applications.includes('storefront')) {
      // Compile the development routes before client request deadlines start.
      // The anonymous reads are empty and the POST probes fail the origin guard.
      const probes = [
        ['/products/browser-warmup', 'GET'], ['/cart', 'GET'], ['/checkout', 'GET'],
        ['/api/account/auth/session', 'GET'], ['/api/cart', 'GET'],
        ['/api/cart/items', 'POST'], ['/api/cart/items/browser-warmup', 'PATCH'],
        ['/api/checkout/attempt', 'GET'], ['/api/checkout/preview', 'POST'], ['/api/checkout/confirm', 'POST'],
      ];
      for (const [route, method] of probes) {
        const response = await fetch(storeOrigin + route, { method, signal: AbortSignal.timeout(120000) });
        assert.ok(response.status < 500, `Storefront warm-up failed for ${route}: ${response.status}`);
        await response.text();
      }
    }
    return { app, prisma, user, password, category, jewelleryGroup, directory, transactions, api, admin: adminOrigin, store: storeOrigin, database, close, restartFrontend };
  } catch (error) {
    await close();
    throw error;
  }
}
