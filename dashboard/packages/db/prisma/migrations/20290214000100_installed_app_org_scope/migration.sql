-- The organization shelf an installed app belongs to. Additive: a nullable
-- column and its index. Every existing row stays null, which is the personal
-- shelf of its owner, so nothing already installed moves or disappears.
ALTER TABLE "InstalledApp" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "InstalledApp_orgId_idx" ON "InstalledApp"("orgId");
