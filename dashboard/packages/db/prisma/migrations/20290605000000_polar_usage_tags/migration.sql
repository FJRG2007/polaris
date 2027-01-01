-- Request tags and how many models refused before the one that answered.
ALTER TABLE "PolarUsage" ADD COLUMN "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "PolarUsage" ADD COLUMN "fallbacks" INTEGER NOT NULL DEFAULT 0;
