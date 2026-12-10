CREATE TABLE "HomepageImage" (
  "slot" TEXT NOT NULL,
  "publicId" TEXT,
  "mediaUrl" TEXT,
  "altText" TEXT,
  CONSTRAINT "HomepageImage_pkey" PRIMARY KEY ("slot"),
  CONSTRAINT "HomepageImage_asset_chk" CHECK (
    num_nonnulls("publicId", "mediaUrl", "altText") IN (0, 3)
  )
);

CREATE UNIQUE INDEX "HomepageImage_publicId_key" ON "HomepageImage"("publicId");

CREATE TABLE "HomepageImageCleanup" (
  "publicId" TEXT NOT NULL,
  "deleteAfter" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "HomepageImageCleanup_pkey" PRIMARY KEY ("publicId")
);

CREATE INDEX "HomepageImageCleanup_deleteAfter_idx" ON "HomepageImageCleanup"("deleteAfter");
