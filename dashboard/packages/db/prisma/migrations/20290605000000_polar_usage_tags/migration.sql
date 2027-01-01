-- Request tags and how many models refused before the one that answered.
ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "fallbacks" INTEGER NOT NULL DEFAULT 0;
