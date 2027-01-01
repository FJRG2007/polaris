-- How a person wants Polar to use their computer. Additive and rerunnable.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "computerUse" JSONB;
