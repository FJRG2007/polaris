-- AlterTable
ALTER TABLE "DriveItemMeta" ADD COLUMN IF NOT EXISTS "size" BIGINT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DriveItemMeta_creatorId_idx" ON "DriveItemMeta"("creatorId");

-- CreateTable
CREATE TABLE IF NOT EXISTS "DriveLimitOverride" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "subjectId" UUID NOT NULL,
    "limits" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriveLimitOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DriveLimitOverride_scope_subjectId_key" ON "DriveLimitOverride"("scope", "subjectId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DriveLimitOverride_scope_idx" ON "DriveLimitOverride"("scope");

-- CreateTable
CREATE TABLE IF NOT EXISTS "DriveUploadReservation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "bytes" BIGINT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriveUploadReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DriveUploadReservation_userId_expiresAt_idx" ON "DriveUploadReservation"("userId", "expiresAt");
