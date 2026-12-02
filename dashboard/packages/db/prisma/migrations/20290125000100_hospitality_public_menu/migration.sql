-- The guest menu by QR: menu translations, and each venue's public menu switch
-- and link. Additive only: three nullable columns, one with a default, and the
-- index that keeps a link unique. Nothing existing changes. Safe to run twice.
-- Reverse:
--   DROP INDEX IF EXISTS "HospitalityVenue_menuSlug_key";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "menuSlug";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "menuEnabled";
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "translations";
--   ALTER TABLE "HospitalityCategory" DROP COLUMN IF EXISTS "translations";
ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "translations" JSONB;

ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "translations" JSONB;

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "menuEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "menuSlug" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityVenue_menuSlug_key" ON "HospitalityVenue"("menuSlug");
