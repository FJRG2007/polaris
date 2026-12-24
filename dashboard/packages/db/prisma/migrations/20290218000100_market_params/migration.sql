-- A model's size in billions of parameters, read off its name, for the marketplace's size filter.
ALTER TABLE "ModelMarketEntry" ADD COLUMN IF NOT EXISTS "paramsB" DOUBLE PRECISION;
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_paramsB_idx" ON "ModelMarketEntry"("paramsB");
