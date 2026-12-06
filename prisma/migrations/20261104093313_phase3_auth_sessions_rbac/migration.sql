-- CreateEnum
CREATE TYPE "AuthAccountStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'BLOCKED');

-- CreateEnum
CREATE TYPE "AuthSubjectType" AS ENUM ('ADMIN', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "OtpPurpose" AS ENUM ('LOGIN', 'REGISTER');

-- CreateTable
CREATE TABLE "AdminUser" (
    "id" UUID NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "status" "AuthAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastLoginAt" TIMESTAMPTZ(3),

    CONSTRAINT "AdminUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAccount" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "phoneNumber" VARCHAR(16) NOT NULL,
    "status" "AuthAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "lastLoginAt" TIMESTAMPTZ(3),

    CONSTRAINT "CustomerAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" UUID NOT NULL,
    "code" VARCHAR(80) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Permission" (
    "id" UUID NOT NULL,
    "code" VARCHAR(120) NOT NULL,
    "description" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "roleId" UUID NOT NULL,
    "permissionId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId","permissionId")
);

-- CreateTable
CREATE TABLE "AdminUserRole" (
    "adminUserId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "assignedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assignedByAdminId" UUID,

    CONSTRAINT "AdminUserRole_pkey" PRIMARY KEY ("adminUserId","roleId")
);

-- CreateTable
CREATE TABLE "AuthSession" (
    "id" UUID NOT NULL,
    "sessionIdentifier" UUID NOT NULL,
    "subjectType" "AuthSubjectType" NOT NULL,
    "adminUserId" UUID,
    "customerAccountId" UUID,
    "refreshTokenHash" BYTEA NOT NULL,
    "tokenFamilyId" UUID NOT NULL,
    "deviceInfo" VARCHAR(300),
    "ipAddress" INET,
    "userAgent" VARCHAR(500),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RotatedRefreshToken" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "rotatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RotatedRefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OtpChallenge" (
    "id" UUID NOT NULL,
    "phoneNumber" VARCHAR(16) NOT NULL,
    "otpHash" TEXT NOT NULL,
    "purpose" "OtpPurpose" NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "invalidatedAt" TIMESTAMPTZ(3),
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "requestIpHash" BYTEA NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OtpChallenge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PasswordResetToken" (
    "id" UUID NOT NULL,
    "adminUserId" UUID NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PasswordResetToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthAttempt" (
    "id" UUID NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "identifierHash" BYTEA NOT NULL,
    "ipHash" BYTEA NOT NULL,
    "succeeded" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuthAuditEvent" (
    "id" UUID NOT NULL,
    "eventType" VARCHAR(100) NOT NULL,
    "actorSubjectType" "AuthSubjectType",
    "actorAdminUserId" UUID,
    "actorCustomerAccountId" UUID,
    "sessionId" UUID,
    "targetType" VARCHAR(80),
    "targetId" VARCHAR(200),
    "ipAddress" INET,
    "userAgent" VARCHAR(500),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthAuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminUser_email_key" ON "AdminUser"("email");

-- CreateIndex
CREATE INDEX "AdminUser_status_createdAt_idx" ON "AdminUser"("status", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerAccount_customerId_key" ON "CustomerAccount"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerAccount_phoneNumber_key" ON "CustomerAccount"("phoneNumber");

-- CreateIndex
CREATE INDEX "CustomerAccount_status_createdAt_idx" ON "CustomerAccount"("status", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "Role_code_key" ON "Role"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Permission_code_key" ON "Permission"("code");

-- CreateIndex
CREATE INDEX "RolePermission_permissionId_idx" ON "RolePermission"("permissionId");

-- CreateIndex
CREATE INDEX "AdminUserRole_roleId_idx" ON "AdminUserRole"("roleId");

-- CreateIndex
CREATE INDEX "AdminUserRole_assignedByAdminId_idx" ON "AdminUserRole"("assignedByAdminId");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_sessionIdentifier_key" ON "AuthSession"("sessionIdentifier");

-- CreateIndex
CREATE UNIQUE INDEX "AuthSession_refreshTokenHash_key" ON "AuthSession"("refreshTokenHash");

-- CreateIndex
CREATE INDEX "AuthSession_adminUserId_expiresAt_idx" ON "AuthSession"("adminUserId", "expiresAt");

-- CreateIndex
CREATE INDEX "AuthSession_customerAccountId_expiresAt_idx" ON "AuthSession"("customerAccountId", "expiresAt");

-- CreateIndex
CREATE INDEX "AuthSession_tokenFamilyId_idx" ON "AuthSession"("tokenFamilyId");

-- CreateIndex
CREATE INDEX "AuthSession_expiresAt_revokedAt_idx" ON "AuthSession"("expiresAt", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RotatedRefreshToken_tokenHash_key" ON "RotatedRefreshToken"("tokenHash");

-- CreateIndex
CREATE INDEX "RotatedRefreshToken_sessionId_rotatedAt_idx" ON "RotatedRefreshToken"("sessionId", "rotatedAt" DESC);

-- CreateIndex
CREATE INDEX "OtpChallenge_phoneNumber_purpose_createdAt_idx" ON "OtpChallenge"("phoneNumber", "purpose", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "OtpChallenge_requestIpHash_createdAt_idx" ON "OtpChallenge"("requestIpHash", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "OtpChallenge_expiresAt_consumedAt_idx" ON "OtpChallenge"("expiresAt", "consumedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetToken_tokenHash_key" ON "PasswordResetToken"("tokenHash");

-- CreateIndex
CREATE INDEX "PasswordResetToken_adminUserId_expiresAt_idx" ON "PasswordResetToken"("adminUserId", "expiresAt");

-- CreateIndex
CREATE INDEX "AuthAttempt_kind_identifierHash_createdAt_idx" ON "AuthAttempt"("kind", "identifierHash", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuthAttempt_kind_ipHash_createdAt_idx" ON "AuthAttempt"("kind", "ipHash", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuthAuditEvent_eventType_createdAt_idx" ON "AuthAuditEvent"("eventType", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuthAuditEvent_actorAdminUserId_createdAt_idx" ON "AuthAuditEvent"("actorAdminUserId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuthAuditEvent_actorCustomerAccountId_createdAt_idx" ON "AuthAuditEvent"("actorCustomerAccountId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuthAuditEvent_targetType_targetId_createdAt_idx" ON "AuthAuditEvent"("targetType", "targetId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminUserRole" ADD CONSTRAINT "AdminUserRole_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminUserRole" ADD CONSTRAINT "AdminUserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminUserRole" ADD CONSTRAINT "AdminUserRole_assignedByAdminId_fkey" FOREIGN KEY ("assignedByAdminId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_customerAccountId_fkey" FOREIGN KEY ("customerAccountId") REFERENCES "CustomerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RotatedRefreshToken" ADD CONSTRAINT "RotatedRefreshToken_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthAuditEvent" ADD CONSTRAINT "AuthAuditEvent_actorAdminUserId_fkey" FOREIGN KEY ("actorAdminUserId") REFERENCES "AdminUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthAuditEvent" ADD CONSTRAINT "AuthAuditEvent_actorCustomerAccountId_fkey" FOREIGN KEY ("actorCustomerAccountId") REFERENCES "CustomerAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuthAuditEvent" ADD CONSTRAINT "AuthAuditEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AuthSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Authentication invariants that Prisma cannot express.
ALTER TABLE "AdminUser" ADD CONSTRAINT "AdminUser_email_normalized_check"
  CHECK ("email" = lower(btrim("email")) AND "email" <> '');

ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_phone_e164_check"
  CHECK ("phoneNumber" ~ '^\+[1-9][0-9]{1,14}$');

ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_subject_check" CHECK (
  ("subjectType" = 'ADMIN' AND "adminUserId" IS NOT NULL AND "customerAccountId" IS NULL)
  OR
  ("subjectType" = 'CUSTOMER' AND "adminUserId" IS NULL AND "customerAccountId" IS NOT NULL)
);
ALTER TABLE "AuthSession" ADD CONSTRAINT "AuthSession_expiry_check"
  CHECK ("expiresAt" > "createdAt");

ALTER TABLE "OtpChallenge" ADD CONSTRAINT "OtpChallenge_phone_e164_check"
  CHECK ("phoneNumber" ~ '^\+[1-9][0-9]{1,14}$');
ALTER TABLE "OtpChallenge" ADD CONSTRAINT "OtpChallenge_attempt_count_check"
  CHECK ("attemptCount" >= 0);
ALTER TABLE "OtpChallenge" ADD CONSTRAINT "OtpChallenge_expiry_check"
  CHECK ("expiresAt" > "createdAt");
ALTER TABLE "OtpChallenge" ADD CONSTRAINT "OtpChallenge_terminal_state_check"
  CHECK (NOT ("consumedAt" IS NOT NULL AND "invalidatedAt" IS NOT NULL));

ALTER TABLE "PasswordResetToken" ADD CONSTRAINT "PasswordResetToken_expiry_check"
  CHECK ("expiresAt" > "createdAt");
