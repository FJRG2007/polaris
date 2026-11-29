-- When a venue's business day ends, in minutes after midnight: a bar that
-- closes at 03:00 sells into the day before until then. Additive with a
-- default, so every existing venue gets 06:00. Safe to run twice.
-- Reverse: ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "dayEndsAt";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "dayEndsAt" INTEGER NOT NULL DEFAULT 360;
