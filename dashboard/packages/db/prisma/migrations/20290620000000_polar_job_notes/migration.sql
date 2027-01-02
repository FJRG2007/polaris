-- A person's own instructions for each recurring job of a repository.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "jobNotes" JSONB;
