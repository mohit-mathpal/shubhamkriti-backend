import {
  Prisma,
  type AuthAccountStatus,
} from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { AuthSubjectType } from './auth.types.js';

export interface AdminSessionRead {
  id: string;
  subjectType: AuthSubjectType;
  expiresAt: Date;
  revokedAt: Date | null;
  adminId: string | null;
  adminStatus: AuthAccountStatus | null;
  email: string | null;
  name: string | null;
  lastLoginAt: Date | null;
  createdAt: Date | null;
  roles: { code: string; name: string; permissions: string[] }[];
}

// One statement gives each request a fresh, consistent session/account/grant
// snapshot. Nested Prisma selects currently use separate relation queries.
// Keep identifiers static and bind the signed session ID through Prisma.sql.
export async function readAdminSession(
  prisma: Pick<PrismaService, '$queryRaw'>,
  sessionId: string,
): Promise<AdminSessionRead | undefined> {
  const rows = await prisma.$queryRaw<AdminSessionRead[]>(Prisma.sql`
    SELECT s."id", s."subjectType"::text AS "subjectType",
           s."expiresAt", s."revokedAt",
           a."id" AS "adminId", a."status"::text AS "adminStatus",
           a."email", a."name", a."lastLoginAt", a."createdAt",
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'code', r."code", 'name', r."name",
               'permissions', COALESCE((
                 SELECT jsonb_agg(p."code")
                 FROM "public"."RolePermission" rp
                 JOIN "public"."Permission" p ON p."id" = rp."permissionId"
                 WHERE rp."roleId" = r."id"
               ), '[]'::jsonb)
             ))
             FROM "public"."AdminUserRole" ar
             JOIN "public"."Role" r ON r."id" = ar."roleId"
             WHERE ar."adminUserId" = a."id"
           ), '[]'::jsonb) AS "roles"
    FROM "public"."AuthSession" s
    LEFT JOIN "public"."AdminUser" a ON a."id" = s."adminUserId"
    WHERE s."id" = ${sessionId}::uuid
  `);
  return rows[0];
}
