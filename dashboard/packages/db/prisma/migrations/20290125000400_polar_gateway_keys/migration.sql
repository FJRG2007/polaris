-- Polar's gateway keys: a periodic health probe on every stored key, budget
-- alerts deduplicated by a unique row, a distribution strategy per owner and
-- provider, and an index for the deployment-wide usage report.
--
-- Additive and rerunnable: columns with defaults, tables and indexes created
-- only when missing, constraints dropped by name before they are added.

ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "probeState" TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "probedAt" TIMESTAMP(3);
ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "probeFailures" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "probeDueAt" TIMESTAMP(3);
ALTER TABLE "UserModelKey" ADD COLUMN IF NOT EXISTS "probeQuota" TEXT;
CREATE INDEX IF NOT EXISTS "UserModelKey_probeDueAt_idx" ON "UserModelKey"("probeDueAt");

CREATE TABLE IF NOT EXISTS "ModelKeyBudgetAlert" (
    "id" UUID NOT NULL,
    "keyId" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ModelKeyBudgetAlert_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ModelKeyBudgetAlert_keyId_period_level_key" ON "ModelKeyBudgetAlert"("keyId", "period", "level");
CREATE INDEX IF NOT EXISTS "ModelKeyBudgetAlert_createdAt_idx" ON "ModelKeyBudgetAlert"("createdAt");
ALTER TABLE "ModelKeyBudgetAlert" DROP CONSTRAINT IF EXISTS "ModelKeyBudgetAlert_keyId_fkey";
ALTER TABLE "ModelKeyBudgetAlert" ADD CONSTRAINT "ModelKeyBudgetAlert_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "UserModelKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "ModelKeyStrategy" (
    "id" UUID NOT NULL,
    "userId" UUID,
    "provider" TEXT NOT NULL,
    "strategy" TEXT NOT NULL DEFAULT 'failover',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ModelKeyStrategy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ModelKeyStrategy_userId_provider_key" ON "ModelKeyStrategy"("userId", "provider");
-- Postgres counts two nulls as distinct, so the deployment's own row (no
-- owner) is kept single by a partial index of its own.
CREATE UNIQUE INDEX IF NOT EXISTS "ModelKeyStrategy_instance_provider_key" ON "ModelKeyStrategy"("provider") WHERE "userId" IS NULL;
ALTER TABLE "ModelKeyStrategy" DROP CONSTRAINT IF EXISTS "ModelKeyStrategy_userId_fkey";
ALTER TABLE "ModelKeyStrategy" ADD CONSTRAINT "ModelKeyStrategy_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "PolarUsage_createdAt_idx" ON "PolarUsage"("createdAt");
