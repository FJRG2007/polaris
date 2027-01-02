-- When a database was given its daily copy. Existing ones are null, so they get theirs.
ALTER TABLE "ManagedDatabase" ADD COLUMN IF NOT EXISTS "copiesOfferedAt" TIMESTAMP(3);
