-- When a shared tap or pin device gives its person up: the seconds it may sit
-- untouched (null: the default in code, 0: never) and whether it asks again after
-- each order is sent (off, the new default). Additive; reversed by dropping both
-- columns.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "staffIdleSeconds" INTEGER;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "staffAskAfterSend" BOOLEAN NOT NULL DEFAULT false;
