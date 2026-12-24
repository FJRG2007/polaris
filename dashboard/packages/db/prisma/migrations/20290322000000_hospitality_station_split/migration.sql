-- Optional kitchen-station features, all off until a manager turns them on.
-- Additive and rerunnable; every default keeps what a venue does today:
-- no product has a prep time, no venue or station fires by prep time, and no
-- line waits to be released (null reads as out).
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "prepMinutes" INTEGER;

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "fireByPrep" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "HospitalityStation" ADD COLUMN IF NOT EXISTS "fireByPrep" TEXT NOT NULL DEFAULT '';

ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "releaseAt" TIMESTAMP(3);
