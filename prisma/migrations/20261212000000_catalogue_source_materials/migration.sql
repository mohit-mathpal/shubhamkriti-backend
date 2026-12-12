ALTER TYPE "MetalCategory" ADD VALUE 'GOLD_14K';
ALTER TYPE "MetalCategory" ADD VALUE 'GOLD_MULTI_PURITY';
ALTER TYPE "MetalCategory" ADD VALUE 'GOLD_UNSPECIFIED';
ALTER TYPE "MetalCategory" ADD VALUE 'GOLD_PLATED';
ALTER TYPE "MetalCategory" ADD VALUE 'GEMSTONE';

-- Zero records an unknown or inapplicable metal weight for a fixed-price item.
ALTER TABLE "ProductVariant"
    DROP CONSTRAINT "ProductVariant_weight_positive_chk",
    ADD CONSTRAINT "ProductVariant_weight_nonnegative_chk" CHECK ("netMetalWeight" >= 0);

ALTER TABLE "OrderItem"
    DROP CONSTRAINT "OrderItem_weight_positive_chk",
    ADD CONSTRAINT "OrderItem_weight_nonnegative_chk" CHECK ("netMetalWeight" >= 0);
