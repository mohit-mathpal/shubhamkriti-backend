-- Corrective Phase 3 hardening. Historical carts and orders are preserved.
BEGIN;

DROP INDEX "Cart_customerId_key";

CREATE UNIQUE INDEX "Cart_one_active_customer_key"
    ON "Cart" ("customerId")
    WHERE "customerId" IS NOT NULL AND "status" = 'ACTIVE';

CREATE TABLE "RegistrationGrant" (
    "id" UUID NOT NULL,
    "phoneNumber" VARCHAR(16) NOT NULL,
    "purpose" "OtpPurpose" NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RegistrationGrant_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "RegistrationGrant_phone_e164_check"
      CHECK ("phoneNumber" ~ '^\+[1-9][0-9]{1,14}$'),
    CONSTRAINT "RegistrationGrant_register_purpose_check"
      CHECK ("purpose" = 'REGISTER'),
    CONSTRAINT "RegistrationGrant_expiry_check"
      CHECK ("expiresAt" > "createdAt"),
    CONSTRAINT "RegistrationGrant_consumed_after_creation_check"
      CHECK ("consumedAt" IS NULL OR "consumedAt" >= "createdAt")
);

CREATE UNIQUE INDEX "RegistrationGrant_tokenHash_key"
    ON "RegistrationGrant"("tokenHash");
CREATE INDEX "RegistrationGrant_phoneNumber_purpose_expiresAt_idx"
    ON "RegistrationGrant"("phoneNumber", "purpose", "expiresAt");
CREATE INDEX "RegistrationGrant_expiresAt_consumedAt_idx"
    ON "RegistrationGrant"("expiresAt", "consumedAt");

COMMIT;
