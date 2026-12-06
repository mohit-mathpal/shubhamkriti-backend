-- This migration was prepared for review only. It has not been applied to Neon.
-- The table, enum, index and foreign-key statements were generated from
-- prisma/schema.prisma with Prisma 7.10.1. The final section contains the
-- PostgreSQL checks, partial indexes and trigger that Prisma cannot express.

-- Prisma executes PostgreSQL migration files as supplied. Keep every statement
-- in one explicit transaction so any error rolls the entire migration back.
BEGIN;

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "CategoryStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "MetalCategory" AS ENUM ('GOLD_9K', 'GOLD_18K', 'GOLD_22K', 'GOLD_24K', 'SILVER');

-- CreateEnum
CREATE TYPE "FulfilmentType" AS ENUM ('READY_TO_SHIP', 'MADE_TO_ORDER', 'BOTH');

-- CreateEnum
CREATE TYPE "MediaType" AS ENUM ('IMAGE', 'VIDEO');

-- CreateEnum
CREATE TYPE "WeightUnit" AS ENUM ('MILLIGRAM', 'GRAM', 'KILOGRAM', 'TROY_OUNCE', 'CARAT');

-- CreateEnum
CREATE TYPE "PricingMode" AS ENUM ('FIXED', 'DYNAMIC');

-- CreateEnum
CREATE TYPE "MakingChargeMethod" AS ENUM ('FIXED_PER_PIECE', 'PER_GRAM', 'PERCENTAGE_OF_METAL_VALUE');

-- CreateEnum
CREATE TYPE "PriceComponentType" AS ENUM ('STONE', 'LABOUR', 'OTHER');

-- CreateTable
CREATE TABLE "Category" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "parentId" UUID,
    "status" "CategoryStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "metalCategory" "MetalCategory" NOT NULL,
    "fulfilmentType" "FulfilmentType" NOT NULL,
    "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductMedia" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "mediaUrl" TEXT NOT NULL,
    "mediaType" "MediaType" NOT NULL,
    "altText" TEXT NOT NULL,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "netMetalWeight" DECIMAL(18,6) NOT NULL,
    "weightUnit" "WeightUnit" NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductOption" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "ProductOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductOptionValue" (
    "id" UUID NOT NULL,
    "optionId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "value" TEXT NOT NULL,

    CONSTRAINT "ProductOptionValue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantOptionSelection" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "optionId" UUID NOT NULL,
    "optionValueId" UUID NOT NULL,

    CONSTRAINT "VariantOptionSelection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductStatusHistory" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "previousStatus" "ProductStatus" NOT NULL,
    "newStatus" "ProductStatus" NOT NULL,
    "changedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetalRate" (
    "id" UUID NOT NULL,
    "metalCategory" "MetalCategory" NOT NULL,
    "rateAmount" DECIMAL(19,6) NOT NULL,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'INR',
    "basisWeight" DECIMAL(18,6) NOT NULL,
    "basisUnit" "WeightUnit" NOT NULL,
    "effectiveAt" TIMESTAMPTZ(3) NOT NULL,
    "recordedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedByStaffId" UUID,
    "note" TEXT,

    CONSTRAINT "MetalRate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantPricing" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "pricingMode" "PricingMode" NOT NULL,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'INR',
    "fixedSellingPrice" DECIMAL(19,4),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "VariantPricing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductMakingChargeRule" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "method" "MakingChargeMethod" NOT NULL,
    "chargeValue" DECIMAL(19,6) NOT NULL,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'INR',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductMakingChargeRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantPriceComponent" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "componentType" "PriceComponentType" NOT NULL,
    "name" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'INR',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "VariantPriceComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VariantStone" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "stoneType" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "totalStoneWeight" DECIMAL(18,6),
    "weightUnit" "WeightUnit",
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "VariantStone_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiamondSpecification" (
    "id" UUID NOT NULL,
    "variantStoneId" UUID NOT NULL,
    "cut" TEXT NOT NULL,
    "colour" TEXT NOT NULL,
    "clarity" TEXT NOT NULL,
    "certificationAuthority" TEXT NOT NULL,
    "certificateNumber" TEXT NOT NULL,
    "otherGradingInformation" TEXT,

    CONSTRAINT "DiamondSpecification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "Category_parentId_status_idx" ON "Category"("parentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "Product_categoryId_status_idx" ON "Product"("categoryId", "status");

-- CreateIndex
CREATE INDEX "Product_metalCategory_status_idx" ON "Product"("metalCategory", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ProductMedia_productId_displayOrder_key" ON "ProductMedia"("productId", "displayOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- This apparently redundant key is the target of the scoped selection FK.
CREATE UNIQUE INDEX "ProductVariant_id_productId_key" ON "ProductVariant"("id", "productId");

-- CreateIndex
CREATE INDEX "ProductVariant_productId_isActive_idx" ON "ProductVariant"("productId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ProductOption_id_productId_key" ON "ProductOption"("id", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductOption_productId_name_ci_key"
    ON "ProductOption" ("productId", lower("name"));

-- CreateIndex
CREATE UNIQUE INDEX "ProductOptionValue_id_optionId_productId_key"
    ON "ProductOptionValue"("id", "optionId", "productId");

-- CreateIndex
CREATE INDEX "ProductOptionValue_optionId_productId_idx"
    ON "ProductOptionValue"("optionId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductOptionValue_optionId_value_ci_key"
    ON "ProductOptionValue" ("optionId", lower("value"));

-- CreateIndex
CREATE INDEX "VariantOptionSelection_optionValueId_optionId_productId_idx"
    ON "VariantOptionSelection"("optionValueId", "optionId", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "VariantOptionSelection_variantId_optionId_key"
    ON "VariantOptionSelection"("variantId", "optionId");

-- CreateIndex
CREATE INDEX "ProductStatusHistory_productId_changedAt_idx" ON "ProductStatusHistory"("productId", "changedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "MetalRate_metalCategory_currencyCode_effectiveAt_key" ON "MetalRate"("metalCategory", "currencyCode", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "VariantPricing_variantId_key" ON "VariantPricing"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductMakingChargeRule_productId_key" ON "ProductMakingChargeRule"("productId");

-- CreateIndex
CREATE INDEX "VariantPriceComponent_variantId_idx" ON "VariantPriceComponent"("variantId");

-- CreateIndex
CREATE INDEX "VariantStone_variantId_idx" ON "VariantStone"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "DiamondSpecification_variantStoneId_key" ON "DiamondSpecification"("variantStoneId");

-- CreateIndex
CREATE UNIQUE INDEX "DiamondSpecification_certificationAuthority_certificateNumb_key" ON "DiamondSpecification"("certificationAuthority", "certificateNumber");

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductOption" ADD CONSTRAINT "ProductOption_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductOptionValue" ADD CONSTRAINT "ProductOptionValue_optionId_productId_fkey" FOREIGN KEY ("optionId", "productId") REFERENCES "ProductOption"("id", "productId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantOptionSelection" ADD CONSTRAINT "VariantOptionSelection_variantId_productId_fkey" FOREIGN KEY ("variantId", "productId") REFERENCES "ProductVariant"("id", "productId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantOptionSelection" ADD CONSTRAINT "VariantOptionSelection_optionValueId_optionId_productId_fkey" FOREIGN KEY ("optionValueId", "optionId", "productId") REFERENCES "ProductOptionValue"("id", "optionId", "productId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductStatusHistory" ADD CONSTRAINT "ProductStatusHistory_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantPricing" ADD CONSTRAINT "VariantPricing_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductMakingChargeRule" ADD CONSTRAINT "ProductMakingChargeRule_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantPriceComponent" ADD CONSTRAINT "VariantPriceComponent_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VariantStone" ADD CONSTRAINT "VariantStone_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DiamondSpecification" ADD CONSTRAINT "DiamondSpecification_variantStoneId_fkey" FOREIGN KEY ("variantStoneId") REFERENCES "VariantStone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- PostgreSQL-only integrity rules not representable in Prisma schema syntax.

ALTER TABLE "Category"
    ADD CONSTRAINT "Category_parent_not_self_chk"
    CHECK ("parentId" IS NULL OR "parentId" <> "id");

ALTER TABLE "ProductMedia"
    ADD CONSTRAINT "ProductMedia_display_order_nonnegative_chk"
    CHECK ("displayOrder" >= 0);

ALTER TABLE "ProductVariant"
    ADD CONSTRAINT "ProductVariant_weight_positive_chk"
    CHECK ("netMetalWeight" > 0);

ALTER TABLE "ProductOption"
    ADD CONSTRAINT "ProductOption_name_trimmed_nonempty_chk"
    CHECK ("name" = btrim("name") AND "name" <> '');

ALTER TABLE "ProductOptionValue"
    ADD CONSTRAINT "ProductOptionValue_value_trimmed_nonempty_chk"
    CHECK ("value" = btrim("value") AND "value" <> '');

ALTER TABLE "ProductStatusHistory"
    ADD CONSTRAINT "ProductStatusHistory_status_changed_chk"
    CHECK ("previousStatus" <> "newStatus");

ALTER TABLE "MetalRate"
    ADD CONSTRAINT "MetalRate_rate_positive_chk"
        CHECK ("rateAmount" > 0),
    ADD CONSTRAINT "MetalRate_basis_weight_positive_chk"
        CHECK ("basisWeight" > 0),
    ADD CONSTRAINT "MetalRate_currency_inr_chk"
        CHECK ("currencyCode" = 'INR');

ALTER TABLE "VariantPricing"
    ADD CONSTRAINT "VariantPricing_mode_price_chk"
        CHECK (
            ("pricingMode" = 'FIXED' AND "fixedSellingPrice" > 0)
            OR ("pricingMode" = 'DYNAMIC' AND "fixedSellingPrice" IS NULL)
        ),
    ADD CONSTRAINT "VariantPricing_currency_inr_chk"
        CHECK ("currencyCode" = 'INR');

ALTER TABLE "ProductMakingChargeRule"
    ADD CONSTRAINT "MakingCharge_value_nonnegative_chk"
        CHECK ("chargeValue" >= 0),
    ADD CONSTRAINT "MakingCharge_percentage_range_chk"
        CHECK (
            "method" <> 'PERCENTAGE_OF_METAL_VALUE'
            OR "chargeValue" BETWEEN 0 AND 100
        ),
    ADD CONSTRAINT "MakingCharge_currency_inr_chk"
        CHECK ("currencyCode" = 'INR');

ALTER TABLE "VariantPriceComponent"
    ADD CONSTRAINT "PriceComponent_amount_nonnegative_chk"
        CHECK ("amount" >= 0),
    ADD CONSTRAINT "PriceComponent_currency_inr_chk"
        CHECK ("currencyCode" = 'INR');

ALTER TABLE "VariantStone"
    ADD CONSTRAINT "VariantStone_quantity_positive_chk"
        CHECK ("quantity" > 0),
    ADD CONSTRAINT "VariantStone_weight_pair_chk"
        CHECK (
            ("totalStoneWeight" IS NULL AND "weightUnit" IS NULL)
            OR ("totalStoneWeight" > 0 AND "weightUnit" IS NOT NULL)
        );

-- Names are stored in canonical trimmed form. The expression indexes above
-- then make uniqueness case-insensitive inside the relevant parent scope.
CREATE FUNCTION "normalize_product_option_text"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_TABLE_NAME = 'ProductOption' THEN
        NEW."name" := btrim(NEW."name");
    ELSE
        NEW."value" := btrim(NEW."value");
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "ProductOption_normalize_name_trg"
BEFORE INSERT OR UPDATE OF "name" ON "ProductOption"
FOR EACH ROW
EXECUTE FUNCTION "normalize_product_option_text"();

CREATE TRIGGER "ProductOptionValue_normalize_value_trg"
BEFORE INSERT OR UPDATE OF "value" ON "ProductOptionValue"
FOR EACH ROW
EXECUTE FUNCTION "normalize_product_option_text"();

-- PostgreSQL partial unique indexes enforce at most one flagged row while still
-- permitting a product and its related rows to be created in one transaction.
CREATE UNIQUE INDEX "ProductVariant_one_default_per_product_key"
    ON "ProductVariant" ("productId")
    WHERE "isDefault" = true;

CREATE UNIQUE INDEX "ProductMedia_one_primary_per_product_key"
    ON "ProductMedia" ("productId")
    WHERE "isPrimary" = true;

-- Prisma can model the unique side of one-to-one relations, but it cannot make
-- the inverse relation required. Deferred constraint triggers preserve nested
-- create/update workflows while requiring complete configuration at commit.
CREATE FUNCTION "assert_product_configuration"("targetProductId" uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "Product" WHERE "id" = "targetProductId") THEN
        IF (SELECT count(*) FROM "ProductVariant"
            WHERE "productId" = "targetProductId" AND "isDefault" = true) <> 1 THEN
            RAISE EXCEPTION 'Product % must have exactly one default variant', "targetProductId";
        END IF;

        IF (SELECT count(*) FROM "ProductMakingChargeRule"
            WHERE "productId" = "targetProductId") <> 1 THEN
            RAISE EXCEPTION 'Product % must have exactly one making-charge rule', "targetProductId";
        END IF;
    END IF;
END;
$$;

CREATE FUNCTION "check_product_configuration"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_TABLE_NAME = 'Product' THEN
        PERFORM "assert_product_configuration"(NEW."id");
    ELSE
        IF TG_OP IN ('UPDATE', 'DELETE') THEN
            PERFORM "assert_product_configuration"(OLD."productId");
        END IF;

        IF TG_OP IN ('INSERT', 'UPDATE') THEN
            PERFORM "assert_product_configuration"(NEW."productId");
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Product_configuration_required_trg"
AFTER INSERT ON "Product"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_product_configuration"();

CREATE CONSTRAINT TRIGGER "ProductVariant_default_required_trg"
AFTER INSERT OR UPDATE OR DELETE ON "ProductVariant"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_product_configuration"();

CREATE CONSTRAINT TRIGGER "MakingCharge_required_trg"
AFTER INSERT OR UPDATE OR DELETE ON "ProductMakingChargeRule"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_product_configuration"();

CREATE FUNCTION "assert_variant_pricing"("targetVariantId" uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ProductVariant" WHERE "id" = "targetVariantId")
       AND (SELECT count(*) FROM "VariantPricing"
            WHERE "variantId" = "targetVariantId") <> 1 THEN
        RAISE EXCEPTION 'ProductVariant % must have exactly one pricing configuration', "targetVariantId";
    END IF;
END;
$$;

CREATE FUNCTION "check_variant_pricing"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_TABLE_NAME = 'ProductVariant' THEN
        PERFORM "assert_variant_pricing"(NEW."id");
    ELSE
        IF TG_OP IN ('UPDATE', 'DELETE') THEN
            PERFORM "assert_variant_pricing"(OLD."variantId");
        END IF;

        IF TG_OP IN ('INSERT', 'UPDATE') THEN
            PERFORM "assert_variant_pricing"(NEW."variantId");
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "ProductVariant_pricing_required_trg"
AFTER INSERT OR UPDATE ON "ProductVariant"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_variant_pricing"();

CREATE CONSTRAINT TRIGGER "VariantPricing_required_trg"
AFTER INSERT OR UPDATE OR DELETE ON "VariantPricing"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "check_variant_pricing"();

-- Product rows are retained and archived. Status changes are recorded
-- automatically, and ordinary physical deletion is rejected.
CREATE FUNCTION "record_product_status_change"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."status" IS DISTINCT FROM NEW."status" THEN
        INSERT INTO "ProductStatusHistory" (
            "id", "productId", "previousStatus", "newStatus", "changedAt"
        ) VALUES (
            gen_random_uuid(), NEW."id", OLD."status", NEW."status", CURRENT_TIMESTAMP
        );
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "Product_record_status_change_trg"
AFTER UPDATE OF "status" ON "Product"
FOR EACH ROW
EXECUTE FUNCTION "record_product_status_change"();

CREATE FUNCTION "reject_product_delete"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Products must be archived; physical deletion requires a separately authorized purge workflow';
END;
$$;

CREATE TRIGGER "Product_reject_delete_trg"
BEFORE DELETE ON "Product"
FOR EACH ROW
EXECUTE FUNCTION "reject_product_delete"();

CREATE FUNCTION "reject_product_status_history_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'ProductStatusHistory is append-only';
END;
$$;

CREATE TRIGGER "ProductStatusHistory_immutable_trg"
BEFORE UPDATE OR DELETE ON "ProductStatusHistory"
FOR EACH ROW
EXECUTE FUNCTION "reject_product_status_history_mutation"();

-- Metal rates are append-only. Correcting a rate means recording a new row with
-- its own effective timestamp; UPDATE and DELETE are rejected at the database.
CREATE FUNCTION "reject_metal_rate_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'MetalRate history is immutable; insert a new effective-dated rate instead';
END;
$$;

CREATE TRIGGER "MetalRate_immutable_trg"
BEFORE UPDATE OR DELETE ON "MetalRate"
FOR EACH ROW
EXECUTE FUNCTION "reject_metal_rate_mutation"();

-- Deferred row triggers do not run for TRUNCATE. Protect every table whose
-- wholesale removal could bypass completeness or immutable-history rules.
CREATE FUNCTION "reject_protected_truncate"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'TRUNCATE is forbidden on protected table %', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER "Product_reject_truncate_trg"
BEFORE TRUNCATE ON "Product"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "ProductVariant_reject_truncate_trg"
BEFORE TRUNCATE ON "ProductVariant"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "ProductMakingChargeRule_reject_truncate_trg"
BEFORE TRUNCATE ON "ProductMakingChargeRule"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "VariantPricing_reject_truncate_trg"
BEFORE TRUNCATE ON "VariantPricing"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "ProductStatusHistory_reject_truncate_trg"
BEFORE TRUNCATE ON "ProductStatusHistory"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "MetalRate_reject_truncate_trg"
BEFORE TRUNCATE ON "MetalRate"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

COMMIT;
