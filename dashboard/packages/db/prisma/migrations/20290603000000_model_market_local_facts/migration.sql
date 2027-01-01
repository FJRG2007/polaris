-- What each open-weight repository publishes, for ordering the marketplace by
-- what a machine can run.
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "localFacts" JSONB;

-- Read again by the background job, which fills the column a batch at a time.
UPDATE "ModelMarketEntry" SET "enrichedAt" = NULL WHERE "weightsRepo" <> '' AND "localFacts" IS NULL;
