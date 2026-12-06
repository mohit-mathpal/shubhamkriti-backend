-- Schema setup only: existing products are not reclassified or backfilled.
BEGIN;
CREATE TYPE "MetalFamily" AS ENUM ('GOLD', 'SILVER');

CREATE TABLE "JewelleryGroup" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "description" TEXT,
  "status" "CategoryStatus" NOT NULL DEFAULT 'ACTIVE',
  "displayOrder" INTEGER NOT NULL DEFAULT 0,
  "metalFamily" "MetalFamily",
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "JewelleryGroup_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "JewelleryGroup_slug_key" ON "JewelleryGroup"("slug");
CREATE INDEX "JewelleryGroup_status_displayOrder_idx" ON "JewelleryGroup"("status", "displayOrder");

CREATE TABLE "_JewelleryGroupToProduct" (
  "A" UUID NOT NULL,
  "B" UUID NOT NULL,
  CONSTRAINT "_JewelleryGroupToProduct_AB_pkey" PRIMARY KEY ("A", "B")
);
CREATE INDEX "_JewelleryGroupToProduct_B_index" ON "_JewelleryGroupToProduct"("B");
ALTER TABLE "_JewelleryGroupToProduct" ADD CONSTRAINT "_JewelleryGroupToProduct_A_fkey" FOREIGN KEY ("A") REFERENCES "JewelleryGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "_JewelleryGroupToProduct" ADD CONSTRAINT "_JewelleryGroupToProduct_B_fkey" FOREIGN KEY ("B") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "JewelleryGroup" ("id", "name", "slug", "metalFamily", "displayOrder", "updatedAt") VALUES
  ('00000000-0000-4000-8000-000000000001', 'Gold', 'gold', 'GOLD', 0, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000002', 'Silver', 'silver', 'SILVER', 1, CURRENT_TIMESTAMP),
  ('00000000-0000-4000-8000-000000000003', 'Diamond', 'diamond', NULL, 2, CURRENT_TIMESTAMP);

COMMIT;
