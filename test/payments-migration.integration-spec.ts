import { Client } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { PrismaClient } from '../src/generated/prisma/client.js';

describe('Wave 2 additive migration compatibility on disposable PostgreSQL', () => {
  it('replays all migrations and preserves existing customer, cart and immutable order records', async () => {
    const url = new URL(process.env.TEST_POSTGRES_ADMIN_URL!);
    const admin = new Client({ connectionString: url.href });
    await admin.connect();
    const database = 'wave2_migration_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE DATABASE "${database}"`);
    url.pathname = '/' + database;
    const sql = new Client({ connectionString: url.href });
    await sql.connect();
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url.href }),
    });
    try {
      const root = new URL('../prisma/migrations/', import.meta.url);
      const entries = (await readdir(root, { withFileTypes: true }))
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
      for (const entry of entries.filter(
        (e) => e !== '20261201010000_paid_commerce',
      ))
        await sql.query(
          await readFile(new URL(entry + '/migration.sql', root), 'utf8'),
        );
      const customer = await prisma.customer.create({
        data: {
          firstName: 'Historical',
          lastName: 'Customer',
          email: 'historical@example.test',
        },
      });
      const cart = await prisma.cart.create({
        data: {
          customerId: customer.id,
          status: 'CHECKED_OUT',
          checkedOutAt: new Date(),
          expiresAt: new Date(Date.now() + 86400000),
        },
      });
      const order = await prisma.order.create({
        data: {
          cartId: cart.id,
          customerId: customer.id,
          status: 'AWAITING_PAYMENT',
          paymentStatus: 'UNPAID',
          fulfilmentMethod: 'SHOWROOM_PICKUP',
          recipientName: 'Historical Customer',
          email: 'historical@example.test',
          phone: '+919876543210',
          subtotal: '25000',
          total: '25000',
          idempotencyKey: randomUUID(),
          idempotencyRequestHash: randomBytes(32),
          expiresAt: new Date(Date.now() + 900000),
        },
      });
      await prisma.orderItem.create({
        data: {
          orderId: order.id,
          productName: 'Historical made ring',
          sku: 'HISTORICAL',
          variantDisplay: { options: [] },
          metalCategory: 'SILVER',
          netMetalWeight: '2',
          weightUnit: 'GRAM',
          fulfilmentType: 'MADE_TO_ORDER',
          quantity: 1,
          unitPrice: '25000',
          lineTotal: '25000',
          pricingBreakdown: { snapshot: 'preserved' },
        },
      });
      const before = await sql.query(
        'SELECT row_to_json(o) AS row FROM "Order" o WHERE "id"=$1',
        [order.id],
      );
      await sql.query(
        await readFile(
          new URL('20261201010000_paid_commerce/migration.sql', root),
          'utf8',
        ),
      );
      const after = await sql.query(
        'SELECT row_to_json(o) AS row FROM "Order" o WHERE "id"=$1',
        [order.id],
      );
      expect(after.rows).toEqual(before.rows);
      expect(
        await prisma.customer.findUnique({ where: { id: customer.id } }),
      ).toEqual(customer);
      expect(await prisma.paymentOrder.count()).toBe(0);
      expect(
        (
          await prisma.orderItem.findFirstOrThrow({
            where: { orderId: order.id },
          })
        ).pricingBreakdown,
      ).toEqual({ snapshot: 'preserved' });
      const tables = await sql.query(
        `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename IN ('PaymentOrder','PaymentAttempt','PaymentRefund','PaymentException','CommerceNotification')`,
      );
      expect(tables.rows).toHaveLength(5);
    } finally {
      await prisma.$disconnect();
      await sql.end();
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      await admin.end();
    }
  }, 120000);
});
