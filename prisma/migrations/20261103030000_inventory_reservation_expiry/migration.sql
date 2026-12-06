-- Prepared for review only. Do not apply this migration to Neon from this checkout.
-- This partial index supports bounded global discovery of expired ACTIVE rows.
BEGIN;

CREATE INDEX "InventoryReservation_active_expiresAt_id_idx"
    ON "InventoryReservation" ("expiresAt", "id")
    WHERE "status" = 'ACTIVE';

COMMIT;
