-- Selling hours of a product in one area ("no paella on the terrace after
-- 16:00"), read together with the product's own and its category's
-- (model/availability). Additive only: one nullable column, null meaning
-- whenever the product itself is sold, which is what every existing area
-- override already is. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityAreaOverride" DROP COLUMN IF EXISTS "schedule";
ALTER TABLE "HospitalityAreaOverride" ADD COLUMN IF NOT EXISTS "schedule" JSONB;
