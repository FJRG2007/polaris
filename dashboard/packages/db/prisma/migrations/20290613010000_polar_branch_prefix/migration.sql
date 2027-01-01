-- The word in front of the branches a person's sessions work on.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "branchPrefix" TEXT NOT NULL DEFAULT '';
