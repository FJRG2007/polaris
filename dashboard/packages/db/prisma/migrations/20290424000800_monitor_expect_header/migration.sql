-- A response header an HTTP monitor requires. Additive only.
ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "expectHeader" TEXT NOT NULL DEFAULT '';
