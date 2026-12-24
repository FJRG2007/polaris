-- The organization a hospitality venue belongs to. Additive: a nullable column
-- and its index. Every existing venue stays null, which means "no organization":
-- it stays listed and usable on every shelf, exactly as before, until a manager
-- assigns it to one in the venue's settings.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "HospitalityVenue_orgId_idx" ON "HospitalityVenue"("orgId");
