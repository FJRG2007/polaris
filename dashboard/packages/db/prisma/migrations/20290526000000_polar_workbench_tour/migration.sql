-- Whether the person has seen the short tour of the workbench.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "tourSeen" BOOLEAN NOT NULL DEFAULT false;
