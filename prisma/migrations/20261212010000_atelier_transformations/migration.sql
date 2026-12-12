CREATE TABLE "AtelierTransformation" (
    "id" UUID NOT NULL,
    "requestHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "pieces" JSONB NOT NULL,
    "form" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AtelierTransformation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AtelierTransformation_createdAt_id_idx" ON "AtelierTransformation"("createdAt", "id");

CREATE TABLE "AtelierTransformationPhoto" (
    "transformationId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "contentType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    CONSTRAINT "AtelierTransformationPhoto_pkey" PRIMARY KEY ("transformationId", "position"),
    CONSTRAINT "AtelierTransformationPhoto_transformationId_fkey" FOREIGN KEY ("transformationId") REFERENCES "AtelierTransformation"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
