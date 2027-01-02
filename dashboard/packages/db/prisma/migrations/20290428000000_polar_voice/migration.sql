-- Voice call settings, per person.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "voice" JSONB;
