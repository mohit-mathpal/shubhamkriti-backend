-- Prepared for review only. Do not apply this migration to Neon from this checkout.
-- Checkout orders preserve immutable commercial and fulfilment snapshots while
-- inventory reservations continue to use the existing audited lifecycle.
BEGIN;

CREATE TYPE "CartStatus" AS ENUM ('ACTIVE', 'CHECKED_OUT');
CREATE TYPE "OrderStatus" AS ENUM (
    'AWAITING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'EXPIRED'
);
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'PAID');
CREATE TYPE "FulfilmentMethod" AS ENUM ('SHOWROOM_PICKUP', 'HOME_DELIVERY');

ALTER TABLE "Cart"
    ADD COLUMN "status" "CartStatus" NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN "checkedOutAt" TIMESTAMPTZ(3);

CREATE TABLE "Order" (
    "id" UUID NOT NULL,
    "publicId" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "customerId" UUID,
    "status" "OrderStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
    "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "fulfilmentMethod" "FulfilmentMethod" NOT NULL,
    "recipientName" VARCHAR(200) NOT NULL,
    "email" VARCHAR(320),
    "phone" VARCHAR(16) NOT NULL,
    "addressLine1" VARCHAR(200),
    "addressLine2" VARCHAR(200),
    "landmark" VARCHAR(200),
    "locality" VARCHAR(120),
    "city" VARCHAR(120),
    "district" VARCHAR(120),
    "state" VARCHAR(120),
    "postalCode" VARCHAR(20),
    "countryCode" CHAR(2),
    "currencyCode" CHAR(3) NOT NULL DEFAULT 'INR',
    "subtotal" DECIMAL(19,2) NOT NULL,
    "total" DECIMAL(19,2) NOT NULL,
    "idempotencyKey" UUID NOT NULL,
    "idempotencyRequestHash" BYTEA NOT NULL,
    "reservationExpiresAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrderItem" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "productId" UUID,
    "variantId" UUID,
    "productName" VARCHAR(200) NOT NULL,
    "sku" VARCHAR(100) NOT NULL,
    "variantDisplay" JSONB NOT NULL,
    "metalCategory" "MetalCategory" NOT NULL,
    "netMetalWeight" DECIMAL(18,6) NOT NULL,
    "weightUnit" "WeightUnit" NOT NULL,
    "fulfilmentType" "FulfilmentType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL(19,2) NOT NULL,
    "lineTotal" DECIMAL(19,2) NOT NULL,
    "pricingBreakdown" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "InventoryReservation" ADD COLUMN "orderItemId" UUID;

CREATE UNIQUE INDEX "Order_publicId_key" ON "Order"("publicId");
CREATE UNIQUE INDEX "Order_cartId_key" ON "Order"("cartId");
CREATE UNIQUE INDEX "Order_cartId_idempotencyKey_key"
    ON "Order"("cartId", "idempotencyKey");
CREATE INDEX "Order_customerId_createdAt_idx"
    ON "Order"("customerId", "createdAt" DESC);
CREATE INDEX "Order_status_reservationExpiresAt_idx"
    ON "Order"("status", "reservationExpiresAt");
CREATE INDEX "OrderItem_orderId_id_idx" ON "OrderItem"("orderId", "id");
CREATE INDEX "OrderItem_productId_idx" ON "OrderItem"("productId");
CREATE INDEX "OrderItem_variantId_idx" ON "OrderItem"("variantId");
CREATE UNIQUE INDEX "InventoryReservation_orderItemId_key"
    ON "InventoryReservation"("orderItemId");

ALTER TABLE "Order" ADD CONSTRAINT "Order_cartId_fkey"
    FOREIGN KEY ("cartId") REFERENCES "Cart"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES "Order"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_productId_fkey"
    FOREIGN KEY ("productId") REFERENCES "Product"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_variantId_fkey"
    FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InventoryReservation"
    ADD CONSTRAINT "InventoryReservation_orderItemId_fkey"
    FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Cart" ADD CONSTRAINT "Cart_checkout_state_chk" CHECK (
    ("status" = 'ACTIVE' AND "checkedOutAt" IS NULL)
    OR ("status" = 'CHECKED_OUT' AND "checkedOutAt" IS NOT NULL)
);

ALTER TABLE "Order"
    ADD CONSTRAINT "Order_contact_name_nonempty_chk"
        CHECK ("recipientName" = btrim("recipientName") AND char_length("recipientName") > 0),
    ADD CONSTRAINT "Order_email_normalized_chk" CHECK (
        "email" IS NULL OR (
            "email" = lower(btrim("email"))
            AND "email" ~ '^[^[:space:]@]+@[^[:space:]@]+$'
        )
    ),
    ADD CONSTRAINT "Order_phone_e164_chk"
        CHECK ("phone" ~ '^\+[1-9][0-9]{1,14}$'),
    ADD CONSTRAINT "Order_currency_inr_chk" CHECK ("currencyCode" = 'INR'),
    ADD CONSTRAINT "Order_amounts_positive_equal_chk"
        CHECK ("subtotal" > 0 AND "total" = "subtotal"),
    ADD CONSTRAINT "Order_address_by_fulfilment_chk" CHECK (
        (
            "fulfilmentMethod" = 'SHOWROOM_PICKUP'
            AND num_nonnulls(
                "addressLine1", "addressLine2", "landmark", "locality",
                "city", "district", "state", "postalCode", "countryCode"
            ) = 0
        ) OR (
            "fulfilmentMethod" = 'HOME_DELIVERY'
            AND num_nonnulls(
                "addressLine1", "locality", "city", "state",
                "postalCode", "countryCode"
            ) = 6
        )
    ),
    ADD CONSTRAINT "Order_country_code_chk"
        CHECK ("countryCode" IS NULL OR "countryCode" ~ '^[A-Z]{2}$'),
    ADD CONSTRAINT "Order_reservation_expiry_chk" CHECK (
        "reservationExpiresAt" IS NULL OR "reservationExpiresAt" > "createdAt"
    );

ALTER TABLE "OrderItem"
    ADD CONSTRAINT "OrderItem_product_name_nonempty_chk"
        CHECK ("productName" = btrim("productName") AND char_length("productName") > 0),
    ADD CONSTRAINT "OrderItem_sku_nonempty_chk"
        CHECK ("sku" = btrim("sku") AND char_length("sku") > 0),
    ADD CONSTRAINT "OrderItem_quantity_positive_chk" CHECK ("quantity" > 0),
    ADD CONSTRAINT "OrderItem_weight_positive_chk" CHECK ("netMetalWeight" > 0),
    ADD CONSTRAINT "OrderItem_amounts_consistent_chk" CHECK (
        "unitPrice" > 0 AND "lineTotal" = "unitPrice" * "quantity"
    ),
    ADD CONSTRAINT "OrderItem_json_objects_chk" CHECK (
        jsonb_typeof("variantDisplay") = 'object'
        AND jsonb_typeof("pricingBreakdown") = 'object'
    );

ALTER TABLE "InventoryReservation"
    ADD CONSTRAINT "InventoryReservation_order_link_chk" CHECK (
        "orderItemId" IS NULL
        OR ("referenceType" = 'ORDER' AND "referenceId" IS NOT NULL)
    );

CREATE FUNCTION "enforce_cart_checkout_state"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" = 'CHECKED_OUT' THEN
        RAISE EXCEPTION 'A checked-out cart is immutable';
    END IF;
    IF NEW."status" = 'CHECKED_OUT' THEN
        IF NEW."checkedOutAt" IS NULL THEN
            RAISE EXCEPTION 'Checked-out carts require a checkout timestamp';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW."checkedOutAt" IS NOT NULL THEN
        RAISE EXCEPTION 'Active carts cannot have a checkout timestamp';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Cart_checkout_lifecycle_trg"
BEFORE UPDATE ON "Cart" FOR EACH ROW
EXECUTE FUNCTION "enforce_cart_checkout_state"();

CREATE FUNCTION "assert_cart_item_mutable"()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target_cart_id uuid;
BEGIN
    target_cart_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."cartId" ELSE NEW."cartId" END;
    IF NOT EXISTS (
        SELECT 1 FROM "Cart"
         WHERE "id" = target_cart_id AND "status" = 'ACTIVE'
    ) THEN
        RAISE EXCEPTION 'Checked-out cart items are immutable';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

CREATE TRIGGER "CartItem_active_cart_only_trg"
BEFORE INSERT OR UPDATE OR DELETE ON "CartItem" FOR EACH ROW
EXECUTE FUNCTION "assert_cart_item_mutable"();

CREATE FUNCTION "enforce_order_lifecycle_and_snapshots"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD."status" IN ('CANCELLED', 'EXPIRED') THEN
        RAISE EXCEPTION 'Terminal orders cannot be updated';
    END IF;
    IF OLD."status" = 'CONFIRMED' AND NEW."status" <> 'CANCELLED' THEN
        RAISE EXCEPTION 'Confirmed orders may only be cancelled';
    END IF;
    IF OLD."status" = 'AWAITING_PAYMENT'
       AND NEW."status" NOT IN ('CONFIRMED', 'CANCELLED', 'EXPIRED') THEN
        RAISE EXCEPTION 'Invalid awaiting-payment order transition';
    END IF;

    IF NEW."publicId" IS DISTINCT FROM OLD."publicId"
       OR NEW."cartId" IS DISTINCT FROM OLD."cartId"
       OR (
           NEW."customerId" IS DISTINCT FROM OLD."customerId"
           AND NOT (OLD."customerId" IS NOT NULL AND NEW."customerId" IS NULL)
       )
       OR NEW."paymentStatus" IS DISTINCT FROM OLD."paymentStatus"
       OR NEW."fulfilmentMethod" IS DISTINCT FROM OLD."fulfilmentMethod"
       OR NEW."recipientName" IS DISTINCT FROM OLD."recipientName"
       OR NEW."email" IS DISTINCT FROM OLD."email"
       OR NEW."phone" IS DISTINCT FROM OLD."phone"
       OR NEW."addressLine1" IS DISTINCT FROM OLD."addressLine1"
       OR NEW."addressLine2" IS DISTINCT FROM OLD."addressLine2"
       OR NEW."landmark" IS DISTINCT FROM OLD."landmark"
       OR NEW."locality" IS DISTINCT FROM OLD."locality"
       OR NEW."city" IS DISTINCT FROM OLD."city"
       OR NEW."district" IS DISTINCT FROM OLD."district"
       OR NEW."state" IS DISTINCT FROM OLD."state"
       OR NEW."postalCode" IS DISTINCT FROM OLD."postalCode"
       OR NEW."countryCode" IS DISTINCT FROM OLD."countryCode"
       OR NEW."currencyCode" IS DISTINCT FROM OLD."currencyCode"
       OR NEW."subtotal" IS DISTINCT FROM OLD."subtotal"
       OR NEW."total" IS DISTINCT FROM OLD."total"
       OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
       OR NEW."idempotencyRequestHash" IS DISTINCT FROM OLD."idempotencyRequestHash"
       OR NEW."reservationExpiresAt" IS DISTINCT FROM OLD."reservationExpiresAt"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'Order commercial and fulfilment snapshots are immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "Order_lifecycle_snapshots_trg"
BEFORE UPDATE ON "Order" FOR EACH ROW
EXECUTE FUNCTION "enforce_order_lifecycle_and_snapshots"();

CREATE FUNCTION "reject_historical_order_mutation"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Historical order records are immutable';
END;
$$;

CREATE TRIGGER "Order_reject_delete_trg"
BEFORE DELETE ON "Order" FOR EACH ROW
EXECUTE FUNCTION "reject_historical_order_mutation"();

CREATE FUNCTION "enforce_order_item_snapshot"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."orderId" IS DISTINCT FROM OLD."orderId"
       OR NEW."productName" IS DISTINCT FROM OLD."productName"
       OR NEW."sku" IS DISTINCT FROM OLD."sku"
       OR NEW."variantDisplay" IS DISTINCT FROM OLD."variantDisplay"
       OR NEW."metalCategory" IS DISTINCT FROM OLD."metalCategory"
       OR NEW."netMetalWeight" IS DISTINCT FROM OLD."netMetalWeight"
       OR NEW."weightUnit" IS DISTINCT FROM OLD."weightUnit"
       OR NEW."fulfilmentType" IS DISTINCT FROM OLD."fulfilmentType"
       OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
       OR NEW."unitPrice" IS DISTINCT FROM OLD."unitPrice"
       OR NEW."lineTotal" IS DISTINCT FROM OLD."lineTotal"
       OR NEW."pricingBreakdown" IS DISTINCT FROM OLD."pricingBreakdown"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
       OR (
           NEW."productId" IS DISTINCT FROM OLD."productId"
           AND NOT (OLD."productId" IS NOT NULL AND NEW."productId" IS NULL)
       )
       OR (
           NEW."variantId" IS DISTINCT FROM OLD."variantId"
           AND NOT (OLD."variantId" IS NOT NULL AND NEW."variantId" IS NULL)
       ) THEN
        RAISE EXCEPTION 'Historical order item snapshots are immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "OrderItem_immutable_trg"
BEFORE UPDATE ON "OrderItem" FOR EACH ROW
EXECUTE FUNCTION "enforce_order_item_snapshot"();
CREATE TRIGGER "OrderItem_reject_delete_trg"
BEFORE DELETE ON "OrderItem" FOR EACH ROW
EXECUTE FUNCTION "reject_historical_order_mutation"();

CREATE FUNCTION "assert_order_reservation_link"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."orderItemId" IS NULL THEN
        RETURN NEW;
    END IF;
    IF NOT EXISTS (
        SELECT 1
          FROM "OrderItem" oi
          JOIN "Inventory" i ON i."id" = NEW."inventoryId"
         WHERE oi."id" = NEW."orderItemId"
           AND oi."variantId" = i."variantId"
    ) THEN
        RAISE EXCEPTION 'Inventory reservation does not match its order item';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "OrderItem" oi
        JOIN "Order" o ON o."id" = oi."orderId"
        WHERE oi."id" = NEW."orderItemId"
          AND o."publicId"::text = NEW."referenceId"
    ) THEN
        RAISE EXCEPTION 'Inventory reservation reference does not match its order';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "OrderItem" oi
        JOIN "Order" o ON o."id" = oi."orderId"
        WHERE oi."id" = NEW."orderItemId"
          AND abs(extract(epoch FROM (
              o."reservationExpiresAt" - NEW."expiresAt"
          ))) < 1
    ) THEN
        RAISE EXCEPTION 'Inventory reservation expiry does not match its order';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "OrderItem" oi
        JOIN "Order" o ON o."id" = oi."orderId"
        WHERE oi."id" = NEW."orderItemId"
          AND o."status" = 'AWAITING_PAYMENT'
    ) THEN
        RAISE EXCEPTION 'Inventory reservation order is not awaiting payment';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "InventoryReservation_validate_order_link_trg"
BEFORE INSERT ON "InventoryReservation" FOR EACH ROW
EXECUTE FUNCTION "assert_order_reservation_link"();

CREATE FUNCTION "expire_order_with_reservation"()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."status" = 'EXPIRED' AND NEW."orderItemId" IS NOT NULL THEN
        UPDATE "Order" o
           SET "status" = 'EXPIRED', "updatedAt" = CURRENT_TIMESTAMP
          FROM "OrderItem" oi
         WHERE oi."id" = NEW."orderItemId"
           AND o."id" = oi."orderId"
           AND o."status" = 'AWAITING_PAYMENT';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "InventoryReservation_expire_order_trg"
AFTER UPDATE OF "status" ON "InventoryReservation" FOR EACH ROW
WHEN (NEW."status" = 'EXPIRED')
EXECUTE FUNCTION "expire_order_with_reservation"();

CREATE TRIGGER "Order_reject_truncate_trg"
BEFORE TRUNCATE ON "Order" FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();
CREATE TRIGGER "OrderItem_reject_truncate_trg"
BEFORE TRUNCATE ON "OrderItem" FOR EACH STATEMENT
EXECUTE FUNCTION "reject_protected_truncate"();

COMMIT;
