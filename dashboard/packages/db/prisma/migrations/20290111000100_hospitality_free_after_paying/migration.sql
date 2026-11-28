-- Whether a table is free at once when its check is paid (a bar) or left to clean first.
-- Additive: every venue keeps today's behaviour, a paid table needs cleaning.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "freeAfterPaying" BOOLEAN NOT NULL DEFAULT false;
