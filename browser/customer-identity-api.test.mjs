import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { integrationEnvironment } from './infrastructure.mjs';
import { DevelopmentDeliveryService } from '../dist/features/auth/delivery.service.js';
import { TokenService } from '../dist/features/auth/token.service.js';
import { SessionService } from '../dist/features/auth/session.service.js';
import { address, call, good, guestOrder, password, product, register, staff } from './wave1-support.mjs';

test('Wave 1 real PostgreSQL API and security acceptance', { timeout: 600000 }, async t => {
  const f = await integrationEnvironment({ applications: [], isolatedPorts: true });
  t.after(() => f.close());
  const a = await register(f, 'api-a'), b = await register(f, 'api-b');
  const admin = await staff(f);
  const p = await product(f, admin);
  let saved;
  await t.test('registration, Argon2 hashing, safe current profile and duplicate identity conflict', async () => {
    const account = await f.prisma.customerAccount.findUniqueOrThrow({ where: { id: a.me.accountId } });
    assert.match(account.passwordHash, /^\$argon2id\$/);
    assert.equal(account.phoneNumber, null);
    assert.equal(a.me.customer.phone, '+919876543210');
    assert.ok(!JSON.stringify(a.me).includes('passwordHash'));
    assert.equal((await call(f, '/customer/auth/register-password', { method: 'POST', data: { firstName: 'Other', lastName: 'Person', email: a.email.toUpperCase(), phoneNumber: '+919876543210', password } })).status, 409);
    assert.equal((await call(f, '/customer/auth/register-password', { method: 'POST', data: { email: 'invalid' } })).status, 400);
  });
  await t.test('login success, uniform failure, customer/staff credentials remain isolated', async () => {
    assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email: a.email, password } })).status, 200);
    for (const email of [a.email, 'unknown@wave1.test', f.user.email])
      assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email, password: 'Wrong-password-42!' } })).status, 401);
    assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email: f.user.email, password: f.password } })).status, 401);
    assert.equal((await call(f, '/admin/auth/login', { method: 'POST', data: { email: a.email, password } })).status, 401);
    assert.equal((await call(f, '/admin/customers', { pair: a.pair })).status, 403);
    assert.equal((await call(f, '/customer/profile', { pair: admin })).status, 403);
  });
  await t.test('profile whitelist, verification clearing and intentionally shared contacts preserve stable identity', async () => {
    await f.prisma.customer.update({ where: { id: a.me.customer.id }, data: { phoneVerifiedAt: new Date(), emailVerifiedAt: new Date() } });
    const profile = await good(f, '/customer/profile', { pair: a.pair, method: 'PATCH', data: { firstName: 'Updated', email: b.email, phone: '+919876543211' } });
    assert.equal(profile.id, a.me.customer.id); assert.equal(profile.emailVerified, false); assert.equal(profile.phoneVerified, false);
    assert.equal((await good(f, '/customer/auth/me', { pair: a.pair })).loginEmail, a.email);
    const cleared = await good(f, '/customer/profile', { pair: a.pair, method: 'PATCH', data: { email: null, phone: null } });
    assert.equal(cleared.email, null); assert.equal(cleared.phone, null);
    await good(f, '/customer/profile', { pair: a.pair, method: 'PATCH', data: { email: b.email, phone: '+919876543211' } });
    for (const data of [{ id: b.me.customer.id }, { customerId: b.me.customer.id }, { status: 'BLOCKED' }, { role: 'ADMIN' }, { phoneVerifiedAt: new Date().toISOString() }, { firstName: null }])
      assert.equal((await call(f, '/customer/profile', { pair: a.pair, method: 'PATCH', data })).status, 400);
    assert.equal((await call(f, `/customer/profile/${b.me.customer.id}`, { pair: a.pair })).status, 404);
  });
  await t.test('address CRUD, atomic competing defaults, clearing, soft deletion and negative ownership', async () => {
    const first = await good(f, '/customer/addresses', { pair: a.pair, method: 'POST', data: { ...address, label: 'Home', isDefault: true } });
    const second = await good(f, '/customer/addresses', { pair: a.pair, method: 'POST', data: { ...address, label: 'Office' } });
    saved = first;
    const foreign = await good(f, '/customer/addresses', { pair: b.pair, method: 'POST', data: address });
    for (const method of ['GET', 'PATCH', 'DELETE'])
      assert.equal((await call(f, `/customer/addresses/${foreign.id}`, { pair: a.pair, method, ...(method === 'PATCH' ? { data: { city: 'Delhi' } } : {}) })).status, 404);
    assert.equal((await call(f, `/customer/addresses/${foreign.id}/default`, { pair: a.pair, method: 'PUT' })).status, 404);
    await Promise.all([first, second].map(a1 => good(f, `/customer/addresses/${a1.id}/default`, { pair: a.pair, method: 'PUT' })));
    const rows = await good(f, '/customer/addresses', { pair: a.pair });
    assert.equal(rows.filter(row => row.isDefault).length, 1);
    assert.ok(!('customerId' in rows[0]));
    await good(f, '/customer/addresses/default', { pair: a.pair, method: 'DELETE' });
    assert.equal((await good(f, '/customer/addresses', { pair: a.pair })).filter(a => a.isDefault).length, 0);
    await good(f, `/customer/addresses/${second.id}/default`, { pair: a.pair, method: 'PUT' });
    await good(f, `/customer/addresses/${second.id}`, { pair: a.pair, method: 'DELETE' });
    assert.equal((await call(f, `/customer/addresses/${second.id}`, { pair: a.pair })).status, 404);
    assert.equal((await call(f, `/customer/addresses/${second.id}`, { pair: a.pair, method: 'PATCH', data: { city: 'Delhi' } })).status, 404);
    assert.equal((await f.prisma.customerAddress.findUniqueOrThrow({ where: { id: second.id } })).isActive, false);
  });
  let receipt;
  await t.test('guest checkout, no contact auto-link, secure explicit claims and immutable historical address', async () => {
    receipt = await guestOrder(f, p, a.email);
    assert.equal((await good(f, '/customer/orders', { pair: a.pair })).total, 0);
    assert.equal((await call(f, `/customer/orders/${receipt.order.orderId}/claim`, { pair: b.pair, method: 'POST' })).status, 404);
    assert.equal((await call(f, `/customer/orders/${receipt.order.orderId}/claim`, { pair: b.pair, method: 'POST', headers: { 'x-cart-token': 'A'.repeat(43) } })).status, 404);
    for (let i = 0; i < 2; i++) await good(f, `/customer/orders/${receipt.order.orderId}/claim`, { pair: a.pair, method: 'POST', headers: { 'x-cart-token': receipt.token } });
    assert.equal((await call(f, `/customer/orders/${receipt.order.orderId}/claim`, { pair: b.pair, method: 'POST', headers: { 'x-cart-token': receipt.token } })).status, 404);
    assert.equal((await call(f, `/customer/orders/${receipt.order.orderId}`, { pair: b.pair })).status, 404);
    await good(f, `/customer/addresses/${saved.id}`, { pair: a.pair, method: 'PATCH', data: { addressLine1: 'Changed current address' } });
    const detail = await good(f, `/customer/orders/${receipt.order.orderId}`, { pair: a.pair });
    assert.equal(detail.deliveryAddress.addressLine1, address.addressLine1);
    assert.equal(detail.total, '2469.00'); assert.equal(detail.items[0].quantity, 2);
    assert.ok(!JSON.stringify(detail).includes('idempotencyRequestHash'));
    assert.equal((await call(f, `/orders/${receipt.order.orderId}`, { headers: { 'x-cart-token': receipt.token } })).status, 200);
    const after = await guestOrder(f, p, a.email, false);
    assert.equal((await f.prisma.order.findUniqueOrThrow({ where: { publicId: after.order.orderId } })).customerId, null);
  });
  await t.test('concurrent competing guest claims have exactly one owner and are idempotent', async () => {
    const r = await guestOrder(f, p);
    await f.prisma.order.update({ where: { publicId: r.order.orderId }, data: { status: 'CONFIRMED', paymentStatus: 'PAID' } });
    const results = await Promise.all([a, b].map(c => call(f, `/customer/orders/${r.order.orderId}/claim`, { method: 'POST', pair: c.pair, headers: { 'x-cart-token': r.token } })));
    assert.deepEqual(results.map(r => r.status).sort(), [200, 404]);
    assert.equal(await f.prisma.authAuditEvent.count({ where: { eventType: 'GUEST_ORDER_CLAIMED', targetId: r.order.orderId } }), 1);
    assert.equal((await f.prisma.order.findUniqueOrThrow({ where: { publicId: r.order.orderId } })).customerId, null);
    const stored = await f.prisma.order.findUniqueOrThrow({ where: { publicId: r.order.orderId } });
    await assert.rejects(f.prisma.guestOrderClaim.update({ where: { orderId: stored.id }, data: { customerId: randomUUID() } }));
  });
  await t.test('authenticated checkout orders are directly owned and share a single scoped history with claims', async () => {
    await good(f, '/customer/cart', { pair: a.pair, method: 'POST' });
    await good(f, '/customer/cart/items', { pair: a.pair, method: 'POST', data: { variantId: p.variants[0].id, quantity: 1 } });
    const data = { fulfilmentMethod: 'SHOWROOM_PICKUP', contact: { recipientName: 'Account checkout', phone: address.recipientPhone, email: a.email } };
    const preview = await good(f, '/customer/checkout/preview', { pair: a.pair, method: 'POST', data });
    const order = await good(f, '/customer/checkout/confirm', { pair: a.pair, method: 'POST', data: { ...data, priceAcknowledgementToken: preview.priceAcknowledgement.token }, headers: { 'idempotency-key': randomUUID() } });
    const stored = await f.prisma.order.findUniqueOrThrow({ where: { publicId: order.orderId } });
    assert.equal(stored.customerId, a.me.customer.id);
    assert.equal(await f.prisma.guestOrderClaim.count({ where: { orderId: stored.id } }), 0);
    assert.equal((await call(f, `/customer/orders/${order.orderId}`, { pair: b.pair })).status, 404);
    const history = await good(f, '/customer/orders', { pair: a.pair });
    assert.ok(history.items.some(row => row.orderId === receipt.order.orderId));
    assert.equal(history.items[0].orderId, order.orderId);
  });
  await t.test('directory backend search, pagination, safe projections and live staff RBAC', async () => {
    for (const q of ['Updated', b.email, '+919876543211', 'Wave Customer']) {
      const result = await good(f, `/admin/customers?q=${encodeURIComponent(q)}&limit=1&page=1`, { pair: admin });
      assert.equal(result.limit, 1); assert.ok(result.total >= 1); assert.ok(result.items.length <= 1);
      assert.ok(!('passwordHash' in result.items[0]) && !('addresses' in result.items[0]));
    }
    const detail = await good(f, `/admin/customers/${a.me.customer.id}`, { pair: admin });
    assert.equal(detail.firstName, 'Updated'); assert.ok(detail.orderCount >= 1);
    assert.ok((await good(f, `/admin/customers/${a.me.customer.id}/addresses`, { pair: admin })).length >= 1);
    assert.ok((await good(f, `/admin/customers/${a.me.customer.id}/orders`, { pair: admin })).total >= 1);
    const role = await f.prisma.role.findUniqueOrThrow({ where: { code: 'ADMIN' } });
    const permission = await f.prisma.permission.findUniqueOrThrow({ where: { code: 'customers.read' } });
    await f.prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } } });
    assert.equal((await call(f, '/admin/customers', { pair: admin })).status, 403);
    await f.prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    const page = await good(f, '/customer/orders?page=1&limit=1', { pair: a.pair });
    assert.ok(page.items.length <= 1); assert.ok(page.items[0].itemCount >= 1);
    assert.equal((await call(f, '/customer/orders?customerId=other', { pair: a.pair })).status, 400);
  });
  await t.test('password recovery generic response, customer/staff token separation, expiration, concurrent single use and session revocation', async () => {
    const delivery = f.app.get(DevelopmentDeliveryService);
    const c = await register(f, 'api-reset');
    const beforeReset = await f.prisma.customerAccount.findUniqueOrThrow({ where: { id: c.me.accountId } });
    for (const email of [c.email, 'absent@wave1.test']) {
      const result = await call(f, '/customer/auth/forgot-password', { method: 'POST', data: { email } });
      assert.equal(result.status, 202); assert.deepEqual(await result.json(), { accepted: true });
    }
    let token = delivery.takeResetToken(c.email, 'customer'); assert.ok(token);
    assert.equal((await call(f, '/admin/auth/reset-password', { method: 'POST', data: { token, newPassword: password } })).status, 401);
    await f.prisma.customerPasswordResetToken.updateMany({ where: { customerAccountId: c.me.accountId }, data: { expiresAt: new Date(Date.now() - 1) } });
    assert.equal((await call(f, '/customer/auth/reset-password', { method: 'POST', data: { token, newPassword: password } })).status, 401);
    await good(f, '/customer/auth/forgot-password', { method: 'POST', data: { email: c.email } });
    token = delivery.takeResetToken(c.email, 'customer');
    const statuses = await Promise.all([1,2].map(() => call(f, '/customer/auth/reset-password', { method: 'POST', data: { token, newPassword: 'New-Customer-Password-43!' } })));
    assert.deepEqual(statuses.map(r => r.status).sort(), [200, 401]);
    assert.equal((await call(f, '/customer/profile', { pair: c.pair })).status, 401);
    assert.equal((await call(f, '/customer/auth/refresh', { method: 'POST', data: { refreshToken: c.pair.refreshToken } })).status, 401);
    assert.equal((await call(f, '/customer/auth/reset-password', { method: 'POST', data: { token, newPassword: password } })).status, 401);
    assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email: c.email, password } })).status, 401);
    assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email: c.email, password: 'New-Customer-Password-43!' } })).status, 200);
    await assert.rejects(f.app.get(SessionService).create({ subjectId: c.me.accountId, subjectType: 'CUSTOMER' }, { ipAddress: null, userAgent: null, deviceInfo: null }, beforeReset.passwordHash));
    const rows = await f.prisma.customerPasswordResetToken.findMany({ where: { customerAccountId: c.me.accountId } });
    assert.ok(rows.every(row => !Buffer.from(row.tokenHash).includes(Buffer.from(token))));
  });
  await t.test('rotation, revoked/expired sessions, invalid access and logout invalidation', async () => {
    const c = await register(f, 'api-session');
    const rotated = await good(f, '/customer/auth/refresh', { method: 'POST', data: { refreshToken: c.pair.refreshToken } });
    assert.notEqual(rotated.refreshToken, c.pair.refreshToken);
    await good(f, '/customer/auth/logout', { method: 'POST', pair: rotated });
    assert.equal((await call(f, '/customer/profile', { pair: rotated })).status, 401);
    const login = await good(f, '/customer/auth/login', { method: 'POST', data: { email: c.email, password } });
    await f.prisma.authSession.updateMany({ where: { customerAccountId: c.me.accountId }, data: { expiresAt: new Date(Date.now() - 1) } });
    assert.equal((await call(f, '/customer/profile', { pair: login })).status, 401);
    const tokens = f.app.get(TokenService);
    assert.equal((await call(f, '/customer/profile', { pair: { accessToken: tokens.createAccessToken({ subjectId: randomUUID(), subjectType: 'CUSTOMER', sessionId: randomUUID() }) } })).status, 401);
    assert.equal((await call(f, '/customer/profile', { pair: { accessToken: 'invalid' } })).status, 401);
  });
  await t.test('persistent login and recovery rate limits return 429 without enumeration', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email: 'limit@wave1.test', password } })).status, 401);
    assert.equal((await call(f, '/customer/auth/login', { method: 'POST', data: { email: 'limit@wave1.test', password } })).status, 429);
    for (let i = 0; i < 5; i++) assert.equal((await call(f, '/customer/auth/forgot-password', { method: 'POST', data: { email: 'limit@wave1.test' } })).status, 202);
    assert.equal((await call(f, '/customer/auth/forgot-password', { method: 'POST', data: { email: 'limit@wave1.test' } })).status, 429);
  });
});

test('complete migration chain preserves pre-existing OTP customer/account/address records', { timeout: 120000 }, async t => {
  const url = new URL(process.env.TEST_POSTGRES_ADMIN_URL);
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname));
  const admin = new Client({ connectionString: url.href }); await admin.connect();
  const database = `wave1_compat_${randomUUID().replaceAll('-','')}`;
  await admin.query(`CREATE DATABASE "${database}"`);
  url.pathname = `/${database}`;
  const client = new Client({ connectionString: url.href }); await client.connect();
  t.after(async () => { await client.end(); await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`); await admin.end(); });
  const root = new URL('../prisma/migrations/', import.meta.url);
  const files = (await readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name).sort();
  for (const name of files.filter(n => n !== '20261201000000_customer_identity')) await client.query(await readFile(new URL(`${name}/migration.sql`, root), 'utf8'));
  const id = randomUUID(), account = randomUUID();
  await client.query('INSERT INTO "Customer" ("id","firstName","lastName","phone","updatedAt") VALUES ($1,\'Existing\',\'Customer\',\'+919876543210\',now())', [id]);
  await client.query('INSERT INTO "CustomerAccount" ("id","customerId","phoneNumber","updatedAt") VALUES ($1,$2,\'+919876543210\',now())', [account,id]);
  const saved = randomUUID();
  await client.query('INSERT INTO "CustomerAddress" ("id","customerId","recipientName","recipientPhone","addressLine1","locality","city","state","postalCode","updatedAt") VALUES ($1,$2,\'Existing Customer\',\'+919876543210\',\'Old Address\',\'Civil Lines\',\'Jaipur\',\'Rajasthan\',\'302001\',now())', [saved,id]);
  await client.query(await readFile(new URL('20261201000000_customer_identity/migration.sql', root), 'utf8'));
  const rows = await client.query('SELECT "customerId", "phoneNumber", "loginEmail", "passwordHash" FROM "CustomerAccount" WHERE "id"=$1', [account]);
  assert.deepEqual(rows.rows, [{ customerId: id, phoneNumber: '+919876543210', loginEmail: null, passwordHash: null }]);
  assert.equal((await client.query('SELECT "addressLine1" FROM "CustomerAddress" WHERE "id"=$1', [saved])).rows[0].addressLine1, 'Old Address');
});
