-- Pipelines for repositories on any forge, run on runner pools. New tables only.
CREATE TABLE IF NOT EXISTS "ForgeAccount" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "login" TEXT NOT NULL,
    "sealedToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ForgeAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ForgeAccount_ownerId_fkey"
        FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ForgeAccount_ownerId_kind_baseUrl_login_key"
    ON "ForgeAccount"("ownerId", "kind", "baseUrl", "login");

CREATE TABLE IF NOT EXISTS "ForgePipeline" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "poolId" UUID NOT NULL,
    "repo" TEXT NOT NULL,
    "defaultBranch" TEXT NOT NULL,
    "workflow" TEXT,
    "triggers" JSONB NOT NULL,
    "allowForks" BOOLEAN NOT NULL DEFAULT false,
    "sealedSecrets" TEXT,
    "sealedHookKey" TEXT NOT NULL,
    "hookId" TEXT,
    "gaps" JSONB NOT NULL DEFAULT '[]',
    "labels" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ForgePipeline_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ForgePipeline_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "ForgeAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ForgePipeline_poolId_fkey"
        FOREIGN KEY ("poolId") REFERENCES "RunnerPool"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ForgePipeline_accountId_idx" ON "ForgePipeline"("accountId");
CREATE INDEX IF NOT EXISTS "ForgePipeline_poolId_idx" ON "ForgePipeline"("poolId");
CREATE INDEX IF NOT EXISTS "ForgePipeline_nextRunAt_idx" ON "ForgePipeline"("nextRunAt");

CREATE TABLE IF NOT EXISTS "ForgeRun" (
    "id" UUID NOT NULL,
    "pipelineId" UUID NOT NULL,
    "dedupe" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "fetchRef" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT '',
    "payload" JSONB NOT NULL,
    "secrets" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "name" TEXT,
    "marker" TEXT,
    "log" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "ForgeRun_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ForgeRun_pipelineId_fkey"
        FOREIGN KEY ("pipelineId") REFERENCES "ForgePipeline"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ForgeRun_pipelineId_dedupe_key" ON "ForgeRun"("pipelineId", "dedupe");
CREATE INDEX IF NOT EXISTS "ForgeRun_pipelineId_createdAt_idx" ON "ForgeRun"("pipelineId", "createdAt");
CREATE INDEX IF NOT EXISTS "ForgeRun_state_createdAt_idx" ON "ForgeRun"("state", "createdAt");
