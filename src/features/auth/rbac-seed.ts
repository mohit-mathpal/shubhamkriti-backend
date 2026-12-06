import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import {
  PERMISSION_DESCRIPTIONS,
  ROLE_DEFINITIONS,
  ROLE_PERMISSION_MAP,
} from './rbac.constants.js';

type SeedClient = PrismaClient | Prisma.TransactionClient;

export async function syncRbacDefinitions(client: SeedClient): Promise<void> {
  for (const [code, description] of Object.entries(PERMISSION_DESCRIPTIONS)) {
    await client.permission.upsert({
      where: { code },
      create: { code, description },
      update: { description },
    });
  }
  for (const [code, definition] of Object.entries(ROLE_DEFINITIONS)) {
    const role = await client.role.upsert({
      where: { code },
      create: { code, ...definition, isSystem: true },
      update: { ...definition, isSystem: true },
    });
    const permissionCodes =
      ROLE_PERMISSION_MAP[code as keyof typeof ROLE_PERMISSION_MAP];
    const permissions = await client.permission.findMany({
      where: { code: { in: [...permissionCodes] } },
      select: { id: true },
    });
    await client.rolePermission.deleteMany({ where: { roleId: role.id } });
    await client.rolePermission.createMany({
      data: permissions.map((permission) => ({
        roleId: role.id,
        permissionId: permission.id,
      })),
    });
  }
}
