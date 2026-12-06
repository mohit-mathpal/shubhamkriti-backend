-- Existing OTP accounts and shared customer contacts are preserved.
ALTER TABLE "CustomerAccount" ALTER COLUMN "phoneNumber" DROP NOT NULL;
ALTER TABLE "CustomerAccount" ADD COLUMN "loginEmail" VARCHAR(320), ADD COLUMN "passwordHash" TEXT;
CREATE UNIQUE INDEX "CustomerAccount_loginEmail_key" ON "CustomerAccount"("loginEmail");
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_credential_check" CHECK (
  "phoneNumber" IS NOT NULL OR ("loginEmail" IS NOT NULL AND "passwordHash" IS NOT NULL)
);
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_email_normalized_check" CHECK (
  "loginEmail" IS NULL OR "loginEmail" = lower(btrim("loginEmail"))
);
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_password_identity_check" CHECK (
  ("loginEmail" IS NULL) = ("passwordHash" IS NULL)
);
CREATE TABLE "CustomerPasswordResetToken" (
  "id" UUID PRIMARY KEY,
  "customerAccountId" UUID NOT NULL REFERENCES "CustomerAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "tokenHash" BYTEA NOT NULL UNIQUE,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "consumedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "CustomerPasswordResetToken_customerAccountId_expiresAt_idx" ON "CustomerPasswordResetToken"("customerAccountId", "expiresAt");
-- Literal prefix search uses existing contact indexes; deterministic history ties.
CREATE INDEX "Order_customerId_createdAt_id_idx" ON "Order"("customerId", "createdAt" DESC, "id" DESC);
-- PostgreSQL's standard extension supports bounded case-insensitive contains search.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "Customer_firstName_search_idx" ON "Customer" USING GIN ("firstName" gin_trgm_ops);
CREATE INDEX "Customer_lastName_search_idx" ON "Customer" USING GIN ("lastName" gin_trgm_ops);
CREATE INDEX "Customer_email_search_idx" ON "Customer" USING GIN ("email" gin_trgm_ops);
CREATE INDEX "Customer_phone_search_idx" ON "Customer" USING GIN ("phone" gin_trgm_ops);

-- Existing order lifecycle/snapshot triggers remain unchanged. Guest ownership
-- is established separately so even terminal historical orders stay immutable.
CREATE TABLE "GuestOrderClaim" (
  "orderId" UUID PRIMARY KEY REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "customerId" UUID NOT NULL REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "GuestOrderClaim_customerId_orderId_idx" ON "GuestOrderClaim"("customerId", "orderId");
CREATE FUNCTION "assert_guest_order_claim"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "Order" o JOIN "Cart" c ON c."id" = o."cartId"
    WHERE o."id" = NEW."orderId" AND o."customerId" IS NULL AND c."customerId" IS NULL AND c."guestTokenHash" IS NOT NULL
  ) THEN RAISE EXCEPTION 'Only guest orders can have a guest ownership claim'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "GuestOrderClaim_validate_trg" BEFORE INSERT ON "GuestOrderClaim"
  FOR EACH ROW EXECUTE FUNCTION "assert_guest_order_claim"();
CREATE TRIGGER "GuestOrderClaim_immutable_trg" BEFORE UPDATE OR DELETE ON "GuestOrderClaim"
  FOR EACH ROW EXECUTE FUNCTION "reject_historical_order_mutation"();
CREATE TRIGGER "GuestOrderClaim_reject_truncate_trg" BEFORE TRUNCATE ON "GuestOrderClaim"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_protected_truncate"();
