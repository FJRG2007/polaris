-- The Hugging Face repository that holds a catalog model's weights, so a hosted
-- open-weight model can be sized, estimated and installed from the same files,
-- and when the background job last read that repository's published facts.
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "weightsRepo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "enrichedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_weightsRepo_idx" ON "ModelMarketEntry"("weightsRepo");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_enrichedAt_idx" ON "ModelMarketEntry"("enrichedAt");
-- Rows already stored: a Hub repository is its own weights.
UPDATE "ModelMarketEntry" SET "weightsRepo" = "modelId" WHERE "source" = 'huggingface' AND "weightsRepo" = '';
