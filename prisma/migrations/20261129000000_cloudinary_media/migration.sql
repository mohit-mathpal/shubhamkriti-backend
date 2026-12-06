-- Additive only: existing rows remain local and READY; no images are moved.
BEGIN;
CREATE TYPE "MediaStorageProvider" AS ENUM ('local', 'cloudinary');
CREATE TYPE "MediaProcessingStatus" AS ENUM ('PENDING', 'READY', 'FAILED');
CREATE TYPE "CloudinaryDeliveryType" AS ENUM ('authenticated', 'upload');
ALTER TABLE "ProductMedia"
  ADD COLUMN "storageProvider" "MediaStorageProvider" NOT NULL DEFAULT 'local',
  ADD COLUMN "cloudinaryPublicId" TEXT,
  ADD COLUMN "cloudinaryAssetId" TEXT,
  ADD COLUMN "version" INTEGER,
  ADD COLUMN "deliveryType" "CloudinaryDeliveryType",
  ADD COLUMN "width" INTEGER,
  ADD COLUMN "height" INTEGER,
  ADD COLUMN "format" VARCHAR(10),
  ADD COLUMN "byteSize" INTEGER,
  ADD COLUMN "processingStatus" "MediaProcessingStatus" NOT NULL DEFAULT 'READY';
CREATE UNIQUE INDEX "ProductMedia_cloudinaryPublicId_key" ON "ProductMedia"("cloudinaryPublicId");
CREATE UNIQUE INDEX "ProductMedia_cloudinaryAssetId_key" ON "ProductMedia"("cloudinaryAssetId");
CREATE INDEX "ProductMedia_storageProvider_deliveryType_idx" ON "ProductMedia"("storageProvider", "deliveryType");
ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_cloudinary_identity_check" CHECK (
  "storageProvider" <> 'cloudinary' OR (
    "cloudinaryPublicId" IS NOT NULL AND "cloudinaryAssetId" IS NOT NULL
    AND "deliveryType" IS NOT NULL AND "version" > 0
    AND "width" > 0 AND "height" > 0 AND "byteSize" > 0
    AND "format" IN ('jpg', 'jpeg', 'png', 'webp')
    AND "version" IS NOT NULL AND "width" IS NOT NULL AND "height" IS NOT NULL
    AND "byteSize" IS NOT NULL AND "format" IS NOT NULL
  )
);
COMMIT;
