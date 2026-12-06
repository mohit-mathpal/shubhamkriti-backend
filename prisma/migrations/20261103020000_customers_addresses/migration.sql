-- This migration was prepared for review only. It has not been applied to Neon.
-- Prisma models the tables and ordinary indexes; the final constraints and
-- partial unique index are PostgreSQL-specific integrity guarantees.

BEGIN;

-- CreateEnum
CREATE TYPE "CustomerStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'BLOCKED');

-- CreateTable
CREATE TABLE "Customer" (
    "id" UUID NOT NULL,
    "firstName" VARCHAR(100) NOT NULL,
    "lastName" VARCHAR(100) NOT NULL,
    "email" VARCHAR(320),
    "phone" VARCHAR(16),
    "phoneVerifiedAt" TIMESTAMPTZ(3),
    "emailVerifiedAt" TIMESTAMPTZ(3),
    "status" "CustomerStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerAddress" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "label" VARCHAR(50),
    "recipientName" VARCHAR(200) NOT NULL,
    "recipientPhone" VARCHAR(16) NOT NULL,
    "addressLine1" VARCHAR(200) NOT NULL,
    "addressLine2" VARCHAR(200),
    "landmark" VARCHAR(200),
    "locality" VARCHAR(120) NOT NULL,
    "city" VARCHAR(120) NOT NULL,
    "district" VARCHAR(120),
    "state" VARCHAR(120) NOT NULL,
    "postalCode" VARCHAR(20) NOT NULL,
    "countryCode" CHAR(2) NOT NULL DEFAULT 'IN',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CustomerAddress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Customer_email_idx" ON "Customer"("email");

-- CreateIndex
CREATE INDEX "Customer_phone_idx" ON "Customer"("phone");

-- CreateIndex
CREATE INDEX "Customer_status_createdAt_idx"
    ON "Customer"("status", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "CustomerAddress_customerId_isActive_createdAt_idx"
    ON "CustomerAddress"("customerId", "isActive", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "CustomerAddress"
    ADD CONSTRAINT "CustomerAddress_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Customer profile values are stored in their normalized application form.
ALTER TABLE "Customer"
    ADD CONSTRAINT "Customer_first_name_nonempty_chk"
        CHECK ("firstName" = btrim("firstName") AND char_length("firstName") > 0),
    ADD CONSTRAINT "Customer_last_name_nonempty_chk"
        CHECK ("lastName" = btrim("lastName") AND char_length("lastName") > 0),
    ADD CONSTRAINT "Customer_email_normalized_chk"
        CHECK (
            "email" IS NULL OR (
                "email" = lower(btrim("email"))
                AND "email" ~ '^[^[:space:]@]+@[^[:space:]@]+$'
            )
        ),
    ADD CONSTRAINT "Customer_phone_e164_chk"
        CHECK ("phone" IS NULL OR "phone" ~ '^\+[1-9][0-9]{1,14}$'),
    ADD CONSTRAINT "Customer_email_verification_contact_chk"
        CHECK ("emailVerifiedAt" IS NULL OR "email" IS NOT NULL),
    ADD CONSTRAINT "Customer_phone_verification_contact_chk"
        CHECK ("phoneVerifiedAt" IS NULL OR "phone" IS NOT NULL);

-- Saved addresses keep flexible international text while rejecting blanks.
ALTER TABLE "CustomerAddress"
    ADD CONSTRAINT "CustomerAddress_label_nonempty_chk"
        CHECK ("label" IS NULL OR ("label" = btrim("label") AND char_length("label") > 0)),
    ADD CONSTRAINT "CustomerAddress_recipient_name_nonempty_chk"
        CHECK ("recipientName" = btrim("recipientName") AND char_length("recipientName") > 0),
    ADD CONSTRAINT "CustomerAddress_recipient_phone_e164_chk"
        CHECK ("recipientPhone" ~ '^\+[1-9][0-9]{1,14}$'),
    ADD CONSTRAINT "CustomerAddress_line1_nonempty_chk"
        CHECK ("addressLine1" = btrim("addressLine1") AND char_length("addressLine1") > 0),
    ADD CONSTRAINT "CustomerAddress_line2_nonempty_chk"
        CHECK ("addressLine2" IS NULL OR ("addressLine2" = btrim("addressLine2") AND char_length("addressLine2") > 0)),
    ADD CONSTRAINT "CustomerAddress_landmark_nonempty_chk"
        CHECK ("landmark" IS NULL OR ("landmark" = btrim("landmark") AND char_length("landmark") > 0)),
    ADD CONSTRAINT "CustomerAddress_locality_nonempty_chk"
        CHECK ("locality" = btrim("locality") AND char_length("locality") > 0),
    ADD CONSTRAINT "CustomerAddress_city_nonempty_chk"
        CHECK ("city" = btrim("city") AND char_length("city") > 0),
    ADD CONSTRAINT "CustomerAddress_district_nonempty_chk"
        CHECK ("district" IS NULL OR ("district" = btrim("district") AND char_length("district") > 0)),
    ADD CONSTRAINT "CustomerAddress_state_nonempty_chk"
        CHECK ("state" = btrim("state") AND char_length("state") > 0),
    ADD CONSTRAINT "CustomerAddress_postal_code_nonempty_chk"
        CHECK ("postalCode" = btrim("postalCode") AND char_length("postalCode") > 0),
    ADD CONSTRAINT "CustomerAddress_country_code_chk"
        CHECK ("countryCode" ~ '^[A-Z]{2}$'),
    ADD CONSTRAINT "CustomerAddress_default_active_chk"
        CHECK (NOT "isDefault" OR "isActive");

-- One active default at most; zero defaults is a valid customer state.
CREATE UNIQUE INDEX "CustomerAddress_one_default_per_customer_uidx"
    ON "CustomerAddress"("customerId")
    WHERE "isDefault";

COMMIT;
