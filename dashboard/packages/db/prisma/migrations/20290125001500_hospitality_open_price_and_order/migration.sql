-- A product whose price is typed at the till when it is sold ("Varios"), and a
-- category whose products keep the order a manager gave them on the order
-- screen instead of best sellers first. Both default to what every existing
-- row did before. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "openPrice";
--   ALTER TABLE "HospitalityCategory" DROP COLUMN IF EXISTS "handOrdered";
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "openPrice" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "handOrdered" BOOLEAN NOT NULL DEFAULT false;
