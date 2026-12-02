-- Polar's model-quality settings: one row per person, holding their prompt
-- compression modes and their named Fusion panels. Every column has a
-- default and Polar reads a missing row as every default.
--
-- Additive only: one new table. Safe to run twice.
-- Reverse: DROP TABLE IF EXISTS "PolarQualitySettings";
CREATE TABLE IF NOT EXISTS "PolarQualitySettings" (
    "ownerId" UUID NOT NULL,
    "compressChat" TEXT NOT NULL DEFAULT 'off',
    "compressApi" TEXT NOT NULL DEFAULT 'off',
    "fusionPresets" JSONB NOT NULL DEFAULT '[]',
    "fusionDefault" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarQualitySettings_pkey" PRIMARY KEY ("ownerId")
);
ALTER TABLE "PolarQualitySettings" DROP CONSTRAINT IF EXISTS "PolarQualitySettings_ownerId_fkey";
ALTER TABLE "PolarQualitySettings" ADD CONSTRAINT "PolarQualitySettings_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
