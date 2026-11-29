-- Custom tenders and tips. Additive and safe to run twice: three venue columns
-- and one refund column (the tip given back, 0 on every refund made before it).
--
-- Every venue that already exists offered a 5% and a 10% tip at payment before
-- tips became a setting, so the columns are added with that as their value for
-- the rows already there (ADD COLUMN fills them with its default) and only then
-- switched to the default of a new venue: tips off, 5/10/15 suggested. A second
-- run adds nothing (IF NOT EXISTS) and never touches a value a venue has since
-- set, because the backfill is the ADD COLUMN itself, not an UPDATE.
-- Reverse: ALTER TABLE "HospitalityRefund" DROP COLUMN IF EXISTS "tip";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tipPercents";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tipsEnabled";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tenders";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tenders" JSONB;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tipsEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "HospitalityVenue" ALTER COLUMN "tipsEnabled" SET DEFAULT false;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tipPercents" INTEGER[] NOT NULL DEFAULT ARRAY[5, 10]::INTEGER[];
ALTER TABLE "HospitalityVenue" ALTER COLUMN "tipPercents" SET DEFAULT ARRAY[5, 10, 15]::INTEGER[];
ALTER TABLE "HospitalityRefund" ADD COLUMN IF NOT EXISTS "tip" INTEGER NOT NULL DEFAULT 0;
