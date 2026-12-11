-- Selling hours for a whole category ("alcohol from 12:00", "food while the
-- kitchen is open"), read together with each product's own (model/availability).
-- Additive only: one nullable column, null meaning always, which is what every
-- existing category already is. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityCategory" DROP COLUMN IF EXISTS "schedule";
ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "schedule" JSONB;
