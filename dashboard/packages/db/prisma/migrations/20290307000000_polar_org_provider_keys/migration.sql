-- Provider keys an organization owns, and who may spend a shared key.
--
-- Additive: two nullable or defaulted columns on each table, their indexes and
-- foreign keys. Every existing row keeps orgId null and audience "" (everyone),
-- so every account and deployment key reads and spends exactly as before.
--
-- An organization's key has no user and an organization; the deployment's has
-- neither. The deployment's partial unique indexes used to say only
-- "userId IS NULL", which would now also count every organization's rows as the
-- deployment's - one organization naming a key "prod" would stop another, and
-- the deployment, from doing the same. They are rebuilt to cover the
-- deployment's rows alone, and each organization gets its own pair. Rebuilding
-- them is safe: the rows they held are exactly the rows the new ones hold.
--
-- The organization's column is a cascading foreign key: a deleted
-- organization's credentials go with it. Clearing it instead would turn every
-- one of them into a deployment key.
--
-- Rerunnable: every statement checks before it acts.

ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "audience" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "UserModelKey_orgId_priority_idx" ON "UserModelKey"("orgId", "priority");

ALTER TABLE "UserModelKey" DROP CONSTRAINT IF EXISTS "UserModelKey_orgId_fkey";
ALTER TABLE "UserModelKey" ADD CONSTRAINT "UserModelKey_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "UserModelKey_instance_name_key";
CREATE UNIQUE INDEX IF NOT EXISTS "UserModelKey_instance_name_key" ON "UserModelKey"("name") WHERE "userId" IS NULL AND "orgId" IS NULL;
DROP INDEX IF EXISTS "UserModelKey_instance_provider_fingerprint_key";
CREATE UNIQUE INDEX IF NOT EXISTS "UserModelKey_instance_provider_fingerprint_key" ON "UserModelKey"("provider", "secretFingerprint") WHERE "userId" IS NULL AND "orgId" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "UserModelKey_org_name_key" ON "UserModelKey"("orgId", "name") WHERE "orgId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "UserModelKey_org_provider_fingerprint_key" ON "UserModelKey"("orgId", "provider", "secretFingerprint") WHERE "orgId" IS NOT NULL;

ALTER TABLE "ModelKeyStrategy" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "ModelKeyStrategy_orgId_idx" ON "ModelKeyStrategy"("orgId");

ALTER TABLE "ModelKeyStrategy" DROP CONSTRAINT IF EXISTS "ModelKeyStrategy_orgId_fkey";
ALTER TABLE "ModelKeyStrategy" ADD CONSTRAINT "ModelKeyStrategy_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX IF EXISTS "ModelKeyStrategy_instance_provider_key";
CREATE UNIQUE INDEX IF NOT EXISTS "ModelKeyStrategy_instance_provider_key" ON "ModelKeyStrategy"("provider") WHERE "userId" IS NULL AND "orgId" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "ModelKeyStrategy_org_provider_key" ON "ModelKeyStrategy"("orgId", "provider") WHERE "orgId" IS NOT NULL;
