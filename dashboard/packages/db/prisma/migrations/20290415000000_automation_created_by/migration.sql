-- Who made each automation, for the list's Owner column.
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "createdById" UUID;

-- Existing rows: a personal one was made by its account, an organization's is
-- credited to whoever published it.
UPDATE "Automation" SET "createdById" = COALESCE("userId", "runAsId") WHERE "createdById" IS NULL;
