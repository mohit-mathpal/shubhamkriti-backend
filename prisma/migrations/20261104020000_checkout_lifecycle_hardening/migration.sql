-- Order expiry is authoritative for unpaid checkout lifecycle. Price preview
-- acknowledgements are opaque, short-lived, server-side snapshots.
BEGIN;

ALTER TABLE "Order" ADD COLUMN "expiresAt" TIMESTAMPTZ(3);

UPDATE "Order"
   SET "expiresAt" = COALESCE(
       "reservationExpiresAt",
       "createdAt" + interval '15 minutes'
   );

ALTER TABLE "Order"
    ALTER COLUMN "expiresAt" SET NOT NULL,
    ADD CONSTRAINT "Order_expiry_after_creation_chk"
        CHECK ("expiresAt" > "createdAt");

CREATE INDEX "Order_awaitingPayment_expiresAt_id_idx"
    ON "Order" ("expiresAt", "id")
    WHERE "status" = 'AWAITING_PAYMENT' AND "paymentStatus" = 'UNPAID';

CREATE TABLE "CheckoutPriceAcknowledgement" (
    "id" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "tokenHash" BYTEA NOT NULL,
    "pricingHash" BYTEA NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CheckoutPriceAcknowledgement_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CheckoutPriceAcknowledgement_hash_lengths_chk"
        CHECK (octet_length("tokenHash") = 32 AND octet_length("pricingHash") = 32),
    CONSTRAINT "CheckoutPriceAcknowledgement_expiry_chk"
        CHECK ("expiresAt" > "createdAt")
);

CREATE UNIQUE INDEX "CheckoutPriceAcknowledgement_tokenHash_key"
    ON "CheckoutPriceAcknowledgement" ("tokenHash");
CREATE INDEX "CheckoutPriceAcknowledgement_cartId_expiresAt_idx"
    ON "CheckoutPriceAcknowledgement" ("cartId", "expiresAt");

ALTER TABLE "CheckoutPriceAcknowledgement"
    ADD CONSTRAINT "CheckoutPriceAcknowledgement_cartId_fkey"
    FOREIGN KEY ("cartId") REFERENCES "Cart"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

DROP TRIGGER "InventoryReservation_expire_order_trg" ON "InventoryReservation";
DROP FUNCTION "expire_order_with_reservation"();

CREATE OR REPLACE FUNCTION "enforce_order_lifecycle_and_snapshots"()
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
    IF NEW."status" = 'EXPIRED' AND OLD."expiresAt" > CURRENT_TIMESTAMP THEN
        RAISE EXCEPTION 'An order cannot expire before its expiry time';
    END IF;
    IF NEW."status" = 'EXPIRED' AND OLD."paymentStatus" = 'PAID' THEN
        RAISE EXCEPTION 'A paid order cannot expire';
    END IF;
    IF OLD."paymentStatus" = 'PAID'
       AND NEW."paymentStatus" IS DISTINCT FROM OLD."paymentStatus" THEN
        RAISE EXCEPTION 'Paid order status is immutable';
    END IF;
    IF OLD."paymentStatus" = 'UNPAID' AND NEW."paymentStatus" = 'PAID'
       AND NEW."status" <> 'CONFIRMED' THEN
        RAISE EXCEPTION 'Payment may only be recorded with confirmation';
    END IF;

    IF NEW."publicId" IS DISTINCT FROM OLD."publicId"
       OR NEW."cartId" IS DISTINCT FROM OLD."cartId"
       OR (
           NEW."customerId" IS DISTINCT FROM OLD."customerId"
           AND NOT (OLD."customerId" IS NOT NULL AND NEW."customerId" IS NULL)
       )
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
       OR NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
       OR NEW."reservationExpiresAt" IS DISTINCT FROM OLD."reservationExpiresAt"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
        RAISE EXCEPTION 'Order commercial and fulfilment snapshots are immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "assert_order_reservation_link"()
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
          AND abs(extract(epoch FROM (o."expiresAt" - NEW."expiresAt"))) < 1
    ) THEN
        RAISE EXCEPTION 'Inventory reservation expiry does not match its order';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "OrderItem" oi
        JOIN "Order" o ON o."id" = oi."orderId"
        WHERE oi."id" = NEW."orderItemId"
          AND o."status" = 'AWAITING_PAYMENT'
          AND o."paymentStatus" = 'UNPAID'
    ) THEN
        RAISE EXCEPTION 'Inventory reservation order is not awaiting payment';
    END IF;
    RETURN NEW;
END;
$$;

COMMIT;
