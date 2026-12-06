import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  CustomersService,
  type CreateCustomerAddressInput,
} from '../src/features/customers/customers.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const migrationUrls = [
  new URL(
    '../prisma/migrations/20261103000000_catalogue_pricing/migration.sql',
    import.meta.url,
  ),
  new URL(
    '../prisma/migrations/20261103010000_inventory_management/migration.sql',
    import.meta.url,
  ),
  new URL(
    '../prisma/migrations/20261103020000_customers_addresses/migration.sql',
    import.meta.url,
  ),
];

let adminClient: Client;
let databaseClient: Client;
let prismaClient: PrismaClient;
let customersService: CustomersService;
let disposableDatabaseName: string;

function getLocalAdminUrl(): URL {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value) {
    throw new Error(
      'TEST_POSTGRES_ADMIN_URL is required and must point to a local disposable PostgreSQL server',
    );
  }

  const url = new URL(value);
  const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !loopbackHosts.has(url.hostname)
  ) {
    throw new Error(
      'Integration tests refuse non-loopback PostgreSQL hosts; Neon and other persistent databases are forbidden',
    );
  }
  return url;
}

function quoteIdentifier(identifier: string): string {
  if (!/^[a-z0-9_]+$/u.test(identifier)) {
    throw new Error(`Unsafe generated database identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

async function createCustomer(
  overrides: { email?: string | null; phone?: string | null } = {},
) {
  const suffix = randomUUID();
  return customersService.createCustomer({
    firstName: '  Asha ',
    lastName: ' Sharma  ',
    email:
      overrides.email === undefined
        ? `Asha.${suffix}@Example.COM`
        : overrides.email,
    phone: overrides.phone === undefined ? '+91 98765-43210' : overrides.phone,
  });
}

function addressInput(
  overrides: Partial<CreateCustomerAddressInput> = {},
): CreateCustomerAddressInput {
  return {
    label: 'Home',
    recipientName: 'Asha Sharma',
    recipientPhone: '+91 98765-43210',
    addressLine1: '12 MG Road',
    locality: 'Indiranagar',
    city: 'Bengaluru',
    state: 'Karnataka',
    postalCode: '560038',
    ...overrides,
  };
}

beforeAll(async () => {
  const adminUrl = getLocalAdminUrl();
  disposableDatabaseName = `shubhamkriti_customers_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  await adminClient.query(
    `CREATE DATABASE ${quoteIdentifier(disposableDatabaseName)}`,
  );

  const databaseUrl = new URL(adminUrl);
  databaseUrl.pathname = `/${disposableDatabaseName}`;
  databaseClient = new Client({ connectionString: databaseUrl.toString() });
  await databaseClient.connect();
  for (const migrationUrl of migrationUrls) {
    await databaseClient.query(await readFile(migrationUrl, 'utf8'));
  }

  const adapter = new PrismaPg({ connectionString: databaseUrl.toString() });
  prismaClient = new PrismaClient({ adapter });
  await prismaClient.$connect();
  customersService = new CustomersService(prismaClient as PrismaService);
});

afterAll(async () => {
  await prismaClient?.$disconnect().catch(() => undefined);
  await databaseClient?.end().catch(() => undefined);
  if (adminClient && disposableDatabaseName) {
    try {
      await adminClient.query(
        `DROP DATABASE ${quoteIdentifier(disposableDatabaseName)} WITH (FORCE)`,
      );
    } finally {
      await adminClient.end();
    }
  }
});

describe('customers PostgreSQL integrity and domain operations', () => {
  it('creates and normalizes a customer with email and phone', async () => {
    const customer = await createCustomer();
    expect(customer).toMatchObject({
      firstName: 'Asha',
      lastName: 'Sharma',
      status: 'ACTIVE',
      phone: '+919876543210',
    });
    expect(customer.email).toBe(customer.email?.toLowerCase());
  });

  it('creates a customer without email', async () => {
    await expect(createCustomer({ email: null })).resolves.toMatchObject({
      email: null,
      phone: '+919876543210',
    });
  });

  it('creates a customer without phone', async () => {
    await expect(createCustomer({ phone: null })).resolves.toMatchObject({
      phone: null,
    });
  });

  it('creates a named persistent profile without either contact', async () => {
    await expect(
      createCustomer({ email: null, phone: null }),
    ).resolves.toMatchObject({ email: null, phone: null });
  });

  it('rejects an invalid customer status', async () => {
    await expect(
      databaseClient.query(
        `INSERT INTO "Customer" (
          "id", "firstName", "lastName", "status", "createdAt", "updatedAt"
        ) VALUES ($1, 'Asha', 'Sharma', 'UNKNOWN', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/CustomerStatus|invalid input value/i);
  });

  it('updates customer profile fields', async () => {
    const customer = await createCustomer();
    await expect(
      customersService.updateCustomer(customer.id, {
        firstName: ' Kavya ',
        lastName: ' Rao ',
      }),
    ).resolves.toMatchObject({ firstName: 'Kavya', lastName: 'Rao' });
  });

  it('clears email verification when the normalized email changes', async () => {
    const customer = await createCustomer();
    await prismaClient.customer.update({
      where: { id: customer.id },
      data: { emailVerifiedAt: new Date() },
    });
    const updated = await customersService.updateCustomer(customer.id, {
      email: `new.${randomUUID()}@example.com`,
    });
    expect(updated.emailVerifiedAt).toBeNull();
  });

  it('clears phone verification when the normalized phone changes', async () => {
    const customer = await createCustomer();
    await prismaClient.customer.update({
      where: { id: customer.id },
      data: { phoneVerifiedAt: new Date() },
    });
    const updated = await customersService.updateCustomer(customer.id, {
      phone: '+44 20 7946 0958',
    });
    expect(updated.phoneVerifiedAt).toBeNull();
  });

  it('preserves verification timestamps when normalized contacts are unchanged', async () => {
    const customer = await createCustomer();
    const verifiedAt = new Date('2026-01-02T03:04:05.000Z');
    await prismaClient.customer.update({
      where: { id: customer.id },
      data: { emailVerifiedAt: verifiedAt, phoneVerifiedAt: verifiedAt },
    });
    const updated = await customersService.updateCustomer(customer.id, {
      email: `  ${customer.email!.toUpperCase()}  `,
      phone: '+91 98765 43210',
    });
    expect(updated.emailVerifiedAt).toEqual(verifiedAt);
    expect(updated.phoneVerifiedAt).toEqual(verifiedAt);
  });

  it('allows duplicate normalized email and phone values', async () => {
    const email = `family.${randomUUID()}@example.com`;
    await createCustomer({ email, phone: '+14155552671' });
    await expect(
      createCustomer({ email: email.toUpperCase(), phone: '+1 415 555 2671' }),
    ).resolves.toMatchObject({ email, phone: '+14155552671' });
  });
});

describe('customer address integrity and lifecycle', () => {
  it('creates an address for a customer with optional fields null', async () => {
    const customer = await createCustomer();
    const address = await customersService.addAddress(
      customer.id,
      addressInput({
        label: null,
        addressLine2: null,
        landmark: null,
        district: null,
      }),
    );
    expect(address).toMatchObject({
      customerId: customer.id,
      label: null,
      addressLine2: null,
      landmark: null,
      district: null,
      countryCode: 'IN',
      isActive: true,
      isDefault: false,
    });
  });

  it('creates multiple addresses for one customer', async () => {
    const customer = await createCustomer();
    await customersService.addAddress(customer.id, addressInput());
    await customersService.addAddress(
      customer.id,
      addressInput({ label: 'Work', addressLine1: '80 Residency Road' }),
    );
    await expect(
      customersService.listActiveAddresses(customer.id),
    ).resolves.toHaveLength(2);
  });

  it('sets one address as default', async () => {
    const customer = await createCustomer();
    const address = await customersService.addAddress(
      customer.id,
      addressInput(),
    );
    await expect(
      customersService.setDefaultAddress(customer.id, address.id),
    ).resolves.toMatchObject({ isDefault: true, isActive: true });
  });

  it('rejects multiple defaults for the same customer at the database boundary', async () => {
    const customer = await createCustomer();
    await customersService.addAddress(
      customer.id,
      addressInput({ isDefault: true }),
    );
    await expect(
      prismaClient.customerAddress.create({
        data: {
          customerId: customer.id,
          ...addressInput({ label: 'Work', isDefault: true }),
          recipientPhone: '+919876543210',
          isDefault: true,
        },
      }),
    ).rejects.toThrow(/one_default_per_customer|unique/i);
  });

  it('allows identical address details for different customers', async () => {
    const first = await createCustomer();
    const second = await createCustomer();
    await customersService.addAddress(first.id, addressInput());
    await expect(
      customersService.addAddress(second.id, addressInput()),
    ).resolves.toMatchObject({ customerId: second.id });
  });

  it('rejects a foreign address when setting a default', async () => {
    const first = await createCustomer();
    const second = await createCustomer();
    const foreignAddress = await customersService.addAddress(
      second.id,
      addressInput(),
    );
    await expect(
      customersService.setDefaultAddress(first.id, foreignAddress.id),
    ).rejects.toThrow(/active customer address was not found/i);
  });

  it('rejects setting an inactive address as default', async () => {
    const customer = await createCustomer();
    const address = await customersService.addAddress(
      customer.id,
      addressInput(),
    );
    await customersService.deactivateAddress(customer.id, address.id);
    await expect(
      customersService.setDefaultAddress(customer.id, address.id),
    ).rejects.toThrow(/active customer address was not found/i);
  });

  it('deactivates a default without selecting a replacement', async () => {
    const customer = await createCustomer();
    const address = await customersService.addAddress(
      customer.id,
      addressInput({ isDefault: true }),
    );
    await expect(
      customersService.deactivateAddress(customer.id, address.id),
    ).resolves.toMatchObject({ isActive: false, isDefault: false });
  });

  it('updates address details without changing ownership', async () => {
    const customer = await createCustomer();
    const address = await customersService.addAddress(
      customer.id,
      addressInput(),
    );
    await expect(
      customersService.updateAddress(customer.id, address.id, {
        city: 'Mysuru',
        label: 'Parents',
      }),
    ).resolves.toMatchObject({
      customerId: customer.id,
      city: 'Mysuru',
      label: 'Parents',
    });
  });

  it('rejects invalid required address fields', async () => {
    const customer = await createCustomer();
    await expect(
      customersService.addAddress(customer.id, addressInput({ city: '  ' })),
    ).rejects.toThrow(/city must contain/i);
    await expect(
      databaseClient.query(
        `INSERT INTO "CustomerAddress" (
          "id", "customerId", "recipientName", "recipientPhone", "addressLine1",
          "locality", "city", "state", "postalCode", "createdAt", "updatedAt"
        ) VALUES ($1, $2, 'Recipient', '+14155552671', '1 Main St',
          'Downtown', '', 'California', '94105', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [randomUUID(), customer.id],
      ),
    ).rejects.toThrow(/CustomerAddress_city_nonempty_chk/i);
  });

  it('normalizes valid international country codes and rejects invalid codes', async () => {
    const customer = await createCustomer();
    await expect(
      customersService.addAddress(
        customer.id,
        addressInput({
          countryCode: 'us',
          recipientPhone: '+1 (415) 555-2671',
          state: 'California',
          postalCode: '94105',
        }),
      ),
    ).resolves.toMatchObject({
      countryCode: 'US',
      recipientPhone: '+14155552671',
    });
    await expect(
      customersService.addAddress(
        customer.id,
        addressInput({ countryCode: 'USA' }),
      ),
    ).rejects.toThrow(/ISO 3166-1 alpha-2/i);
  });
});

describe('default-address transactions, concurrency, and retention', () => {
  it('switches the default address atomically', async () => {
    const customer = await createCustomer();
    const first = await customersService.addAddress(
      customer.id,
      addressInput({ isDefault: true }),
    );
    const second = await customersService.addAddress(
      customer.id,
      addressInput({ label: 'Work' }),
    );
    await customersService.setDefaultAddress(customer.id, second.id);
    const addresses = await prismaClient.customerAddress.findMany({
      where: { customerId: customer.id },
      orderBy: { id: 'asc' },
    });
    expect(addresses.filter((address) => address.isDefault)).toHaveLength(1);
    expect(
      addresses.find((address) => address.id === first.id)?.isDefault,
    ).toBe(false);
    expect(
      addresses.find((address) => address.id === second.id)?.isDefault,
    ).toBe(true);
  });

  it('rolls back clearing the old default when the replacement update fails', async () => {
    const customer = await createCustomer();
    const current = await customersService.addAddress(
      customer.id,
      addressInput({ isDefault: true }),
    );
    const inactive = await customersService.addAddress(
      customer.id,
      addressInput({ label: 'Old' }),
    );
    await customersService.deactivateAddress(customer.id, inactive.id);

    await databaseClient.query('BEGIN');
    try {
      await databaseClient.query(
        `UPDATE "CustomerAddress" SET "isDefault" = false WHERE "id" = $1`,
        [current.id],
      );
      await expect(
        databaseClient.query(
          `UPDATE "CustomerAddress" SET "isDefault" = true WHERE "id" = $1`,
          [inactive.id],
        ),
      ).rejects.toThrow(/CustomerAddress_default_active_chk/i);
    } finally {
      await databaseClient.query('ROLLBACK');
    }

    await expect(
      prismaClient.customerAddress.findUniqueOrThrow({
        where: { id: current.id },
      }),
    ).resolves.toMatchObject({ isDefault: true });
  });

  it('permits customers with no default and no saved addresses', async () => {
    const customer = await createCustomer();
    await expect(
      customersService.listActiveAddresses(customer.id),
    ).resolves.toEqual([]);
    const address = await customersService.addAddress(
      customer.id,
      addressInput(),
    );
    expect(address.isDefault).toBe(false);
  });

  it("does not affect another customer's addresses when deactivating", async () => {
    const first = await createCustomer();
    const second = await createCustomer();
    const firstAddress = await customersService.addAddress(
      first.id,
      addressInput({ isDefault: true }),
    );
    const secondAddress = await customersService.addAddress(
      second.id,
      addressInput({ isDefault: true }),
    );
    await customersService.deactivateAddress(first.id, firstAddress.id);
    await expect(
      prismaClient.customerAddress.findUniqueOrThrow({
        where: { id: secondAddress.id },
      }),
    ).resolves.toMatchObject({ isActive: true, isDefault: true });
  });

  it('serializes concurrent attempts and leaves at most one default', async () => {
    const customer = await createCustomer();
    const first = await customersService.addAddress(
      customer.id,
      addressInput({ label: 'Home' }),
    );
    const second = await customersService.addAddress(
      customer.id,
      addressInput({ label: 'Work' }),
    );
    await Promise.all([
      customersService.setDefaultAddress(customer.id, first.id),
      customersService.setDefaultAddress(customer.id, second.id),
    ]);
    const defaults = await prismaClient.customerAddress.count({
      where: { customerId: customer.id, isDefault: true },
    });
    expect(defaults).toBe(1);
  });

  it('cascades mutable saved addresses on explicit hard customer deletion', async () => {
    const customer = await createCustomer();
    await customersService.addAddress(customer.id, addressInput());
    await prismaClient.customer.delete({ where: { id: customer.id } });
    await expect(
      prismaClient.customerAddress.count({
        where: { customerId: customer.id },
      }),
    ).resolves.toBe(0);
  });

  it('does not create a customer or guest-customer row for guest checkout data', async () => {
    const before = await prismaClient.customer.count();
    const guestCheckoutSnapshot = {
      name: 'Guest Buyer',
      email: 'guest@example.com',
      phone: '+14155552671',
      shippingAddress: addressInput({ countryCode: 'US' }),
    };
    expect(guestCheckoutSnapshot.name).toBe('Guest Buyer');
    await expect(prismaClient.customer.count()).resolves.toBe(before);
    const guestTable = await databaseClient.query<{
      table_name: string | null;
    }>(`SELECT to_regclass('public."GuestCustomer"')::text AS table_name`);
    expect(guestTable.rows[0]?.table_name).toBeNull();
  });
});
