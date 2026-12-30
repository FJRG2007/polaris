-- CI backends: provider accounts and ordered groups a runner pool can place jobs on.
CREATE TABLE IF NOT EXISTS "CiBackend" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "encryptedKey" BYTEA NOT NULL,
    "keyNonce" BYTEA NOT NULL,
    "keyKeyId" TEXT NOT NULL,
    "monthlyMinutes" INTEGER,
    "readyAt" TIMESTAMP(3),
    "cooldownUntil" TIMESTAMP(3),
    "lastFailure" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CiBackend_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CiBackend_connectionId_key" ON "CiBackend"("connectionId");
CREATE INDEX IF NOT EXISTS "CiBackend_ownerId_idx" ON "CiBackend"("ownerId");

CREATE TABLE IF NOT EXISTS "CiBackendGroup" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'fallback',
    "members" JSONB NOT NULL,
    "turn" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CiBackendGroup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "CiBackendGroup_ownerId_idx" ON "CiBackendGroup"("ownerId");

ALTER TABLE "RunnerPool" ADD COLUMN IF NOT EXISTS "backendGroupId" UUID;
ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "backendId" UUID;
ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "externalId" TEXT;
ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "externalUrl" TEXT;
CREATE INDEX IF NOT EXISTS "RunnerJob_backendId_startedAt_idx" ON "RunnerJob"("backendId", "startedAt");

ALTER TABLE "CiBackend" DROP CONSTRAINT IF EXISTS "CiBackend_ownerId_fkey";
ALTER TABLE "CiBackend" ADD CONSTRAINT "CiBackend_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CiBackend" DROP CONSTRAINT IF EXISTS "CiBackend_connectionId_fkey";
ALTER TABLE "CiBackend" ADD CONSTRAINT "CiBackend_connectionId_fkey"
    FOREIGN KEY ("connectionId") REFERENCES "UserConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CiBackendGroup" DROP CONSTRAINT IF EXISTS "CiBackendGroup_ownerId_fkey";
ALTER TABLE "CiBackendGroup" ADD CONSTRAINT "CiBackendGroup_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RunnerPool" DROP CONSTRAINT IF EXISTS "RunnerPool_backendGroupId_fkey";
ALTER TABLE "RunnerPool" ADD CONSTRAINT "RunnerPool_backendGroupId_fkey"
    FOREIGN KEY ("backendGroupId") REFERENCES "CiBackendGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "RunnerJob" DROP CONSTRAINT IF EXISTS "RunnerJob_backendId_fkey";
ALTER TABLE "RunnerJob" ADD CONSTRAINT "RunnerJob_backendId_fkey"
    FOREIGN KEY ("backendId") REFERENCES "CiBackend"("id") ON DELETE SET NULL ON UPDATE CASCADE;
