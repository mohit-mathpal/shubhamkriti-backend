import type { PrismaClient } from '../../src/generated/prisma/client.js';

// Historical unsupported rows exist only as test fixtures. Production seed supports two roles.
export const HISTORICAL_ROLES = [
  'CATALOGUE_MANAGER',
  'INVENTORY_MANAGER',
  'ORDER_MANAGER',
  'CUSTOMER_SUPPORT',
] as const;
export async function historicalRoles(prisma: PrismaClient) {
  const permissions = await prisma.permission.findMany({
    where: { code: { startsWith: 'catalogue.' } },
  });
  for (const code of HISTORICAL_ROLES) {
    await prisma.role.create({
      data: {
        code,
        name: `Historical ${code}`,
        permissions: {
          create: permissions.map((permission) => ({
            permissionId: permission.id,
          })),
        },
      },
    });
  }
}
