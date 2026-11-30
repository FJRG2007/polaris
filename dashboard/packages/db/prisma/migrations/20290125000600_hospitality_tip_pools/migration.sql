-- A venue's tip pool: how the shift's tips are shared among the staff at close.
-- Null (every existing venue) is no pooling, which is how tips worked before.
--
-- Reverse:
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tipPool";

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tipPool" JSONB;
