-- A venue's phone, email, website and logo for its papers and the customer
-- screen. Additive: new columns with defaults, nothing existing is touched.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "phone" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "email" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "website" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "logo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "logoRaster" JSONB;
