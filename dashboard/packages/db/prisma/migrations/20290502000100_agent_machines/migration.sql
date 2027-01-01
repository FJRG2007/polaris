-- The machine a Code session runs on: its size, whether it is paused, machines a
-- person saved, shared preview links and per-environment limits. Additive.
CREATE TABLE IF NOT EXISTS "AgentMachine" (
    "sessionId" UUID NOT NULL,
    "size" TEXT NOT NULL DEFAULT '',
    "cpus" DOUBLE PRECISION,
    "memoryMb" INTEGER,
    "pausedAt" TIMESTAMP(3),
    "pausedBy" TEXT,
    "pausedSeconds" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "startedFromId" UUID,
    "warnedAt" TIMESTAMP(3),
    "removedAt" TIMESTAMP(3),
    CONSTRAINT "AgentMachine_pkey" PRIMARY KEY ("sessionId")
);
CREATE INDEX IF NOT EXISTS "AgentMachine_pausedAt_idx" ON "AgentMachine"("pausedAt");
CREATE INDEX IF NOT EXISTS "AgentMachine_startedFromId_idx" ON "AgentMachine"("startedFromId");
ALTER TABLE "AgentMachine" DROP CONSTRAINT IF EXISTS "AgentMachine_sessionId_fkey";
ALTER TABLE "AgentMachine" ADD CONSTRAINT "AgentMachine_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "AgentEnvironmentMachine" (
    "environmentId" UUID NOT NULL,
    "size" TEXT NOT NULL DEFAULT '',
    "cpus" DOUBLE PRECISION,
    "memoryMb" INTEGER,
    "idlePauseMinutes" INTEGER,
    "maxRunMinutes" INTEGER,
    "deleteArchivedDays" INTEGER,
    CONSTRAINT "AgentEnvironmentMachine_pkey" PRIMARY KEY ("environmentId")
);
ALTER TABLE "AgentEnvironmentMachine" DROP CONSTRAINT IF EXISTS "AgentEnvironmentMachine_environmentId_fkey";
ALTER TABLE "AgentEnvironmentMachine" ADD CONSTRAINT "AgentEnvironmentMachine_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "AgentEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "AgentSavedMachine" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "hostId" UUID,
    "image" TEXT NOT NULL,
    "sessionId" UUID,
    "state" TEXT NOT NULL DEFAULT 'saving',
    "sizeBytes" BIGINT,
    "copy" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentSavedMachine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AgentSavedMachine_ownerId_createdAt_idx" ON "AgentSavedMachine"("ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "AgentSavedMachine_state_idx" ON "AgentSavedMachine"("state");

CREATE TABLE IF NOT EXISTS "AgentPreviewShare" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "createdById" UUID NOT NULL,
    "port" INTEGER NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "passwordHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentPreviewShare_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AgentPreviewShare_tokenHash_key" ON "AgentPreviewShare"("tokenHash");
CREATE INDEX IF NOT EXISTS "AgentPreviewShare_sessionId_createdAt_idx" ON "AgentPreviewShare"("sessionId", "createdAt");
ALTER TABLE "AgentPreviewShare" DROP CONSTRAINT IF EXISTS "AgentPreviewShare_sessionId_fkey";
ALTER TABLE "AgentPreviewShare" ADD CONSTRAINT "AgentPreviewShare_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
