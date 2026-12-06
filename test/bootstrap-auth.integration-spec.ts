import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Client } from 'pg';
import { runAuthBootstrap } from '../src/features/auth/bootstrap-auth.js';

let adminClient: Client;
let databaseClient: Client;
let databaseName: string;
let databaseUrl: string;

function localAdminUrl(): URL {
  const value = process.env.TEST_POSTGRES_ADMIN_URL;
  if (!value) throw new Error('TEST_POSTGRES_ADMIN_URL is required');
  const url = new URL(value);
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)) {
    throw new Error('Bootstrap tests refuse non-loopback databases');
  }
  return url;
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z0-9_]+$/u.test(value)) throw new Error('Unsafe database name');
  return `"${value}"`;
}

async function applyMigrations(client: Client): Promise<void> {
  const root = new URL('../prisma/migrations/', import.meta.url);
  const entries = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const entry of entries) {
    await client.query(
      await readFile(new URL(`${entry}/migration.sql`, root), 'utf8'),
    );
  }
}

function environment(email: string, password = 'Bootstrap-password-42!') {
  return {
    DIRECT_URL: databaseUrl,
    BOOTSTRAP_SUPER_ADMIN_EMAIL: email,
    BOOTSTRAP_SUPER_ADMIN_PASSWORD: password,
    BOOTSTRAP_SUPER_ADMIN_NAME: 'Bootstrap Owner',
    ARGON2_MEMORY_COST_KIB: '8192',
    ARGON2_TIME_COST: '2',
    ARGON2_PARALLELISM: '1',
  } as NodeJS.ProcessEnv;
}

beforeAll(async () => {
  const adminUrl = localAdminUrl();
  databaseName = `shubhamkriti_bootstrap_test_${randomUUID().replaceAll('-', '')}`;
  adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  await adminClient.query(`CREATE DATABASE ${quoteIdentifier(databaseName)}`);
  const url = new URL(adminUrl);
  url.pathname = `/${databaseName}`;
  databaseUrl = url.toString();
  databaseClient = new Client({ connectionString: databaseUrl });
  await databaseClient.connect();
  await applyMigrations(databaseClient);
}, 120_000);

afterAll(async () => {
  await databaseClient?.end();
  if (adminClient && databaseName) {
    await adminClient.query(
      `DROP DATABASE IF EXISTS ${quoteIdentifier(databaseName)} WITH (FORCE)`,
    );
  }
  await adminClient?.end();
});

describe('SUPER_ADMIN bootstrap serialization', () => {
  it('creates exactly one complete SUPER_ADMIN under concurrent bootstrap and remains idempotent', async () => {
    const results = await Promise.all([
      runAuthBootstrap(environment('first-bootstrap@example.com')),
      runAuthBootstrap(environment('second-bootstrap@example.com')),
    ]);
    expect(results.sort()).toEqual(['already-exists', 'created']);
    const state = await databaseClient.query<{
      id: string;
      email: string;
      passwordHash: string;
      superRoles: number;
    }>(
      `SELECT a."id", a."email", a."passwordHash",
              count(aur."roleId") FILTER (WHERE r."code" = 'SUPER_ADMIN')::int
                AS "superRoles"
         FROM "AdminUser" a
         LEFT JOIN "AdminUserRole" aur ON aur."adminUserId" = a."id"
         LEFT JOIN "Role" r ON r."id" = aur."roleId"
        GROUP BY a."id"`,
    );
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]!.superRoles).toBe(1);
    const originalHash = state.rows[0]!.passwordHash;

    await expect(
      runAuthBootstrap(
        environment(state.rows[0]!.email, 'Different-password-42!'),
      ),
    ).resolves.toBe('already-exists');
    const after = await databaseClient.query<{ passwordHash: string }>(
      `SELECT "passwordHash" FROM "AdminUser" WHERE "id" = $1`,
      [state.rows[0]!.id],
    );
    expect(after.rows[0]!.passwordHash).toBe(originalHash);
    expect(
      await databaseClient.query(`SELECT 1 FROM "AdminUserRole"`),
    ).toMatchObject({ rowCount: 1 });
  });
});
