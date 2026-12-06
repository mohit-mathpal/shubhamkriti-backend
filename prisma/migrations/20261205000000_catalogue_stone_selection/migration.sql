ALTER TABLE "VariantStone"
  ALTER COLUMN "quantity" DROP NOT NULL,
  ADD COLUMN "isCatalogueStone" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "VariantStone_catalogue_weight_chk" CHECK (
    ("quantity" IS NOT NULL OR "isCatalogueStone")
    AND (NOT "isCatalogueStone"
      OR ("totalStoneWeight" IS NOT NULL AND "weightUnit" IS NOT DISTINCT FROM 'CARAT'::"WeightUnit"))
  );

CREATE UNIQUE INDEX "VariantStone_catalogue_selection_key"
  ON "VariantStone" ("variantId") WHERE "isCatalogueStone";
