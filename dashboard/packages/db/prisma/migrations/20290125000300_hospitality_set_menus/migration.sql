-- Set menus ("menú del día"): a product with courses to choose from, sold as one
-- line, whose chosen dishes go to their own stations as lines of their own.
-- Additive only: three columns, nullable or with a default, nothing existing
-- changes. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "setMenu";
--   ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "setOf";
--   ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "setName";
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "setMenu" JSONB;

ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "setOf" UUID;

ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "setName" TEXT NOT NULL DEFAULT '';
