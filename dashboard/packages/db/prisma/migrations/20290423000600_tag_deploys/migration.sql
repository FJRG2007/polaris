-- A service may follow tags instead of a branch.
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "tagPattern" TEXT;
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "lastTag" TEXT;
