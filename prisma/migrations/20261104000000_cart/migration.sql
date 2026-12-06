-- Prepared for review only. Do not apply this migration to Neon from this checkout.
-- Cart rows are intentionally ephemeral and never reserve or mutate inventory.
BEGIN;

CREATE TABLE "Cart" (
    "id" UUID NOT NULL,
    "publicId" UUID NOT NULL,
    "guestTokenHash" BYTEA,
    "customerId" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Cart_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CartItem" (
    "id" UUID NOT NULL,
    "publicId" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CartItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Cart_publicId_key" ON "Cart"("publicId");
CREATE UNIQUE INDEX "Cart_guestTokenHash_key" ON "Cart"("guestTokenHash");
CREATE UNIQUE INDEX "Cart_customerId_key" ON "Cart"("customerId");
CREATE INDEX "Cart_expiresAt_id_idx" ON "Cart"("expiresAt", "id");
CREATE UNIQUE INDEX "CartItem_publicId_key" ON "CartItem"("publicId");
CREATE UNIQUE INDEX "CartItem_cartId_variantId_key" ON "CartItem"("cartId", "variantId");
CREATE INDEX "CartItem_variantId_idx" ON "CartItem"("variantId");

ALTER TABLE "Cart"
    ADD CONSTRAINT "Cart_customerId_fkey"
    FOREIGN KEY ("customerId") REFERENCES "Customer"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CartItem"
    ADD CONSTRAINT "CartItem_cartId_fkey"
    FOREIGN KEY ("cartId") REFERENCES "Cart"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CartItem"
    ADD CONSTRAINT "CartItem_variantId_fkey"
    FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Cart"
    ADD CONSTRAINT "Cart_exactly_one_owner_chk"
        CHECK (num_nonnulls("guestTokenHash", "customerId") = 1),
    ADD CONSTRAINT "Cart_expiry_after_creation_chk"
        CHECK ("expiresAt" > "createdAt");

ALTER TABLE "CartItem"
    ADD CONSTRAINT "CartItem_quantity_positive_chk"
        CHECK ("quantity" > 0);

COMMIT;
