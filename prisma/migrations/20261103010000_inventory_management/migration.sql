-- Prepared for review only. Do not apply this migration to Neon from this checkout.
-- The base DDL follows Prisma 7.10.1 output; the latter section contains
-- PostgreSQL-only integrity and audit protections that Prisma cannot model.
BEGIN;

-- CreateEnum
CREATE TYPE "InventoryMovementType" AS ENUM (
    'STOCK_IN',
    'STOCK_OUT',
    'ADJUSTMENT_IN',
    'ADJUSTMENT_OUT',
    'RESERVATION',
    'RESERVATION_RELEASE',
    'SALE'
);

-- CreateEnum
CREATE TYPE "InventoryReservationStatus" AS ENUM (
    'ACTIVE',
    'RELEASED',
    'CONSUMED',
    'EXPIRED'
);

-- CreateTable
CREATE TABLE "Inventory" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantityOnHand" INTEGER NOT NULL DEFAULT 0,
    "quantityReserved" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Inventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" UUID NOT NULL,
    "inventoryId" UUID NOT NULL,
    "movementType" "InventoryMovementType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "quantityBefore" INTEGER NOT NULL,
    "quantityAfter" INTEGER NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "reason" TEXT,
    "actorStaffId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryReservation" (
    "id" UUID NOT NULL,
    "inventoryId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" "InventoryReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "releasedAt" TIMESTAMPTZ(3),

    CONSTRAINT "InventoryReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Inventory_variantId_key" ON "Inventory"("variantId");

-- CreateIndex
CREATE INDEX "InventoryMovement_inventoryId_createdAt_idx"
    ON "InventoryMovement"("inventoryId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "InventoryMovement_referenceType_referenceId_idx"
    ON "InventoryMovement"("referenceType", "referenceId");

-- CreateIndex
CREATE INDEX "InventoryReservation_inventoryId_status_expiresAt_idx"
    ON "InventoryReservation"("inventoryId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "InventoryReservation_referenceType_referenceId_idx"
    ON "InventoryReservation"("referenceType", "referenceId");

-- AddForeignKey
ALTER TABLE "Inventory"
    ADD CONSTRAINT "Inventory_variantId_fkey"
    FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement"
    ADD CONSTRAINT "InventoryMovement_inventoryId_fkey"
    FOREIGN KEY ("inventoryId") REFERENCES "Inventory"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation"
    ADD CONSTRAINT "InventoryReservation_inventoryId_fkey"
    FOREIGN KEY ("inventoryId") REFERENCES "Inventory"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- PostgreSQL-only constraints and triggers.

ALTER TABLE "Inventory"
    ADD CONSTRAINT "Inventory_on_hand_nonnegative_chk"
        CHECK ("quantityOnHand" >= 0),
    ADD CONSTRAINT "Inventory_reserved_nonnegative_chk"
        CHECK ("quantityReserved" >= 0),
    ADD CONSTRAINT "Inventory_reserved_not_over_on_hand_chk"
        CHECK ("quantityReserved" <= "quantityOnHand");

ALTER TABLE "InventoryMovement"
    ADD CONSTRAINT "InventoryMovement_quantity_positive_chk"
        CHECK ("quantity" > 0),
    ADD CONSTRAINT "InventoryMovement_balances_nonnegative_chk"
        CHECK ("quantityBefore" >= 0 AND "quantityAfter" >= 0),
    ADD CONSTRAINT "InventoryMovement_direction_consistent_chk"
        CHECK (
            (
                "movementType" IN ('STOCK_IN', 'ADJUSTMENT_IN', 'RESERVATION')
                AND "quantityAfter" = "quantityBefore" + "quantity"
            )
            OR
            (
                "movementType" IN (
                    'STOCK_OUT', 'ADJUSTMENT_OUT',
                    'RESERVATION_RELEASE', 'SALE'
                )
                AND "quantityAfter" = "quantityBefore" - "quantity"
            )
        ),
    ADD CONSTRAINT "InventoryMovement_reference_pair_chk"
        CHECK ("referenceId" IS NULL OR "referenceType" IS NOT NULL),
    ADD CONSTRAINT "InventoryMovement_reference_type_nonempty_chk"
        CHECK (
            "referenceType" IS NULL
            OR ("referenceType" = btrim("referenceType") AND "referenceType" <> '')
        );

ALTER TABLE "InventoryReservation"
    ADD CONSTRAINT "InventoryReservation_quantity_positive_chk"
        CHECK ("quantity" > 0),
    ADD CONSTRAINT "InventoryReservation_reference_type_nonempty_chk"
        CHECK (
            "referenceType" = btrim("referenceType")
            AND "referenceType" <> ''
        ),
    ADD CONSTRAINT "InventoryReservation_expiry_after_creation_chk"
        CHECK ("expiresAt" > "createdAt"),
    ADD CONSTRAINT "InventoryReservation_release_timestamp_chk"
        CHECK (
            ("status" IN ('ACTIVE', 'CONSUMED') AND "releasedAt" IS NULL)
            OR
            ("status" IN ('RELEASED', 'EXPIRED') AND "releasedAt" IS NOT NULL)
        );

-- Only ready-to-ship-capable products may acquire an inventory balance.
-- BOTH remains eligible because its ready-to-ship path uses stock.
CREATE FUNCTION "assert_inventory_variant_is_stockable"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    fulfilment "FulfilmentType";
BEGIN
    SELECT p."fulfilmentType"
      INTO fulfilment
      FROM "ProductVariant" v
      JOIN "Product" p ON p."id" = v."productId"
     WHERE v."id" = NEW."variantId";

    IF fulfilment = 'MADE_TO_ORDER' THEN
        RAISE EXCEPTION 'Made-to-order variants do not use inventory balances';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "Inventory_stockable_variant_trg"
BEFORE INSERT OR UPDATE OF "variantId" ON "Inventory"
FOR EACH ROW
EXECUTE FUNCTION "assert_inventory_variant_is_stockable"();

CREATE FUNCTION "reject_stocked_product_becoming_made_to_order"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."fulfilmentType" = 'MADE_TO_ORDER'
       AND OLD."fulfilmentType" IS DISTINCT FROM NEW."fulfilmentType"
       AND EXISTS (
           SELECT 1
             FROM "ProductVariant" v
             JOIN "Inventory" i ON i."variantId" = v."id"
            WHERE v."productId" = NEW."id"
       ) THEN
        RAISE EXCEPTION 'A product with inventory cannot become made-to-order';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "Product_reject_stocked_made_to_order_trg"
BEFORE UPDATE OF "fulfilmentType" ON "Product"
FOR EACH ROW
EXECUTE FUNCTION "reject_stocked_product_becoming_made_to_order"();

-- Movement snapshots refer to the affected balance: physical movement types
-- use quantityOnHand; RESERVATION and RESERVATION_RELEASE use quantityReserved.
CREATE FUNCTION "validate_inventory_movement_snapshot"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    current_balance integer;
BEGIN
    IF NEW."movementType" IN ('RESERVATION', 'RESERVATION_RELEASE') THEN
        SELECT "quantityReserved" INTO current_balance
          FROM "Inventory" WHERE "id" = NEW."inventoryId";
    ELSE
        SELECT "quantityOnHand" INTO current_balance
          FROM "Inventory" WHERE "id" = NEW."inventoryId";
    END IF;

    IF current_balance IS DISTINCT FROM NEW."quantityAfter" THEN
        RAISE EXCEPTION 'Inventory movement after-quantity must match the affected current balance';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "InventoryMovement_validate_snapshot_trg"
BEFORE INSERT ON "InventoryMovement"
FOR EACH ROW
EXECUTE FUNCTION "validate_inventory_movement_snapshot"();

-- At commit, every changed balance must have a matching movement written by
-- the same PostgreSQL transaction. This closes the audit gap for direct SQL or
-- accidental Prisma delegate updates that bypass the inventory service.
CREATE FUNCTION "assert_inventory_balance_change_audited"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    old_on_hand integer := 0;
    old_reserved integer := 0;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        old_on_hand := OLD."quantityOnHand";
        old_reserved := OLD."quantityReserved";
    END IF;

    IF old_on_hand IS DISTINCT FROM NEW."quantityOnHand"
       AND NOT EXISTS (
           SELECT 1
             FROM "InventoryMovement" m
            WHERE m."inventoryId" = NEW."id"
              AND m."movementType" IN (
                  'STOCK_IN', 'STOCK_OUT', 'ADJUSTMENT_IN',
                  'ADJUSTMENT_OUT', 'SALE'
              )
              AND m."quantityBefore" = old_on_hand
              AND m."quantityAfter" = NEW."quantityOnHand"
              AND m.xmin::text::bigint = pg_current_xact_id()::text::bigint
       ) THEN
        RAISE EXCEPTION 'Inventory on-hand balance change requires a matching movement in the same transaction';
    END IF;

    IF old_reserved IS DISTINCT FROM NEW."quantityReserved"
       AND NOT EXISTS (
           SELECT 1
             FROM "InventoryMovement" m
            WHERE m."inventoryId" = NEW."id"
              AND m."movementType" IN ('RESERVATION', 'RESERVATION_RELEASE')
              AND m."quantityBefore" = old_reserved
              AND m."quantityAfter" = NEW."quantityReserved"
              AND m.xmin::text::bigint = pg_current_xact_id()::text::bigint
       ) THEN
        RAISE EXCEPTION 'Inventory reserved balance change requires a matching movement in the same transaction';
    END IF;

    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Inventory_balance_change_audited_trg"
AFTER INSERT OR UPDATE ON "Inventory"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "assert_inventory_balance_change_audited"();

-- A reservation is created ACTIVE and may make exactly one terminal
-- transition. Its identity, quantity, reference and expiry are immutable.
CREATE FUNCTION "enforce_inventory_reservation_lifecycle"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'ACTIVE'
           OR NEW."releasedAt" IS NOT NULL
           OR NEW."expiresAt" <= CURRENT_TIMESTAMP THEN
            RAISE EXCEPTION 'A new inventory reservation must be active and expire in the future';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."status" <> 'ACTIVE' THEN
        RAISE EXCEPTION 'Inventory reservation is already terminal';
    END IF;

    IF NEW."status" = 'ACTIVE' THEN
        RAISE EXCEPTION 'Inventory reservation updates must make one terminal transition';
    END IF;

    IF NEW."inventoryId" IS DISTINCT FROM OLD."inventoryId"
       OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
       OR NEW."referenceType" IS DISTINCT FROM OLD."referenceType"
       OR NEW."referenceId" IS DISTINCT FROM OLD."referenceId"
       OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'Inventory reservation identity and terms are immutable';
    END IF;

    IF NEW."status" = 'CONSUMED' AND OLD."expiresAt" <= CURRENT_TIMESTAMP THEN
        RAISE EXCEPTION 'Expired inventory reservations cannot be consumed';
    END IF;

    IF NEW."status" = 'EXPIRED' AND OLD."expiresAt" > CURRENT_TIMESTAMP THEN
        RAISE EXCEPTION 'An inventory reservation cannot expire before its expiry time';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "InventoryReservation_lifecycle_trg"
BEFORE INSERT OR UPDATE ON "InventoryReservation"
FOR EACH ROW
EXECUTE FUNCTION "enforce_inventory_reservation_lifecycle"();

-- Audit rows are append-only under ordinary application operations.
CREATE FUNCTION "reject_inventory_movement_mutation"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'InventoryMovement is append-only';
END;
$$;

CREATE TRIGGER "InventoryMovement_immutable_trg"
BEFORE UPDATE OR DELETE ON "InventoryMovement"
FOR EACH ROW
EXECUTE FUNCTION "reject_inventory_movement_mutation"();

CREATE TRIGGER "Inventory_reject_truncate_trg"
BEFORE TRUNCATE ON "Inventory"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "InventoryMovement_reject_truncate_trg"
BEFORE TRUNCATE ON "InventoryMovement"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

CREATE TRIGGER "InventoryReservation_reject_truncate_trg"
BEFORE TRUNCATE ON "InventoryReservation"
FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

COMMIT;
