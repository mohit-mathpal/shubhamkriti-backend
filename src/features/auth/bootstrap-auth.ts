import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import * as argon2 from 'argon2';
import { pathToFileURL } from 'node:url';
import { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { normalizeEmail, normalizeName } from './normalization.js';
import {
  assertArgon2SecurityOptions,
  assertPasswordPolicy,
  type Argon2SecurityOptions,
} from './password.service.js';
import { ROLE_CODES } from './rbac.constants.js';
import { syncRbacDefinitions } from './rbac-seed.js';

export interface BootstrapConfiguration {
  connectionString: string;
  email: string;
  password: string;
  name: string;
  argon2: Argon2SecurityOptions;
}

export type BootstrapResult =
  'created' | 'assigned-existing' | 'already-exists';

export function validateBootstrapConfiguration(
  environment: NodeJS.ProcessEnv,
): BootstrapConfiguration {
  const connectionString = environment.DIRECT_URL ?? environment.DATABASE_URL;
  const emailInput = environment.BOOTSTRAP_SUPER_ADMIN_EMAIL;
  const password = environment.BOOTSTRAP_SUPER_ADMIN_PASSWORD;
  const nameInput = environment.BOOTSTRAP_SUPER_ADMIN_NAME;
  if (!connectionString || !emailInput || !password || !nameInput) {
    throw new Error(
      'DIRECT_URL (or DATABASE_URL) and all BOOTSTRAP_SUPER_ADMIN_* variables are required',
    );
  }
  assertPasswordPolicy(password);
  const argon2Options = {
    memoryCost: parseInteger(
      environment.ARGON2_MEMORY_COST_KIB,
      65_536,
      'ARGON2_MEMORY_COST_KIB',
    ),
    timeCost: parseInteger(environment.ARGON2_TIME_COST, 3, 'ARGON2_TIME_COST'),
    parallelism: parseInteger(
      environment.ARGON2_PARALLELISM,
      1,
      'ARGON2_PARALLELISM',
    ),
  };
  assertArgon2SecurityOptions(argon2Options);
  return {
    connectionString,
    email: normalizeEmail(emailInput),
    password,
    name: normalizeName(nameInput),
    argon2: argon2Options,
  };
}

export async function runAuthBootstrap(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<BootstrapResult> {
  const configuration = validateBootstrapConfiguration(environment);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: configuration.connectionString }),
  });
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw(Prisma.sql`
          WITH lock_acquired AS (
            SELECT pg_advisory_xact_lock(hashtextextended('last-super-admin', 3))
          ) SELECT true AS "locked" FROM lock_acquired
        `);
        await syncRbacDefinitions(tx);
        const superRole = await tx.role.findUniqueOrThrow({
          where: { code: ROLE_CODES.SUPER_ADMIN },
        });
        const existingSuperAdmin = await tx.adminUser.findFirst({
          where: {
            status: 'ACTIVE',
            roles: { some: { roleId: superRole.id } },
          },
          select: { id: true },
        });
        if (existingSuperAdmin) return 'already-exists';

        const existing = await tx.adminUser.findUnique({
          where: { email: configuration.email },
        });
        if (existing) {
          if (existing.status !== 'ACTIVE') {
            throw new Error(
              'The bootstrap administrator already exists but is not active',
            );
          }
          await tx.adminUserRole.upsert({
            where: {
              adminUserId_roleId: {
                adminUserId: existing.id,
                roleId: superRole.id,
              },
            },
            create: { adminUserId: existing.id, roleId: superRole.id },
            update: {},
          });
          return 'assigned-existing';
        }

        const passwordHash = await argon2.hash(configuration.password, {
          type: argon2.argon2id,
          ...configuration.argon2,
        });
        const admin = await tx.adminUser.create({
          data: {
            email: configuration.email,
            passwordHash,
            name: configuration.name,
          },
        });
        await tx.adminUserRole.create({
          data: { adminUserId: admin.id, roleId: superRole.id },
        });
        await tx.authAuditEvent.create({
          data: {
            eventType: 'SUPER_ADMIN_BOOTSTRAPPED',
            actorSubjectType: 'ADMIN',
            actorAdminUserId: admin.id,
            targetType: 'ADMIN_USER',
            targetId: admin.id,
          },
        });
        return 'created';
      },
      { maxWait: 30_000, timeout: 60_000 },
    );
  } finally {
    await prisma.$disconnect();
  }
}

function parseInteger(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!/^[0-9]+$/u.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return Boolean(entry) && import.meta.url === pathToFileURL(entry).href;
}

if (isMainModule()) {
  runAuthBootstrap().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Bootstrap failed';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
