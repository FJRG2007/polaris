-- Token limits and the cached-prompt price, as the catalogs publish them, and
-- the key that groups the providers offering the same model. Additive and
-- rerunnable: existing rows keep working and get their key below.
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "maxOutputTokens" INTEGER;
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "maxInputTokens" INTEGER;
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "priceCachedIn" DOUBLE PRECISION;
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "modelKey" TEXT NOT NULL DEFAULT '';

UPDATE "ModelMarketEntry"
SET "modelKey" = lower(regexp_replace("modelId", '^.*/', ''))
WHERE "modelKey" = '';

CREATE INDEX IF NOT EXISTS "ModelMarketEntry_modelKey_idx" ON "ModelMarketEntry"("modelKey");
