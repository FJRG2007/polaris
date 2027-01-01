-- Always-on Polar agents: their triggers, runs, memory, approvals and sharing.
ALTER TABLE "PolarAgent"
    ADD COLUMN IF NOT EXISTS "alwaysOn" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "paused" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "pausedReason" TEXT,
    ADD COLUMN IF NOT EXISTS "avatar" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "triggers" JSONB,
    ADD COLUMN IF NOT EXISTS "eventNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "limits" JSONB,
    ADD COLUMN IF NOT EXISTS "codeRepoId" UUID,
    ADD COLUMN IF NOT EXISTS "codeMode" TEXT NOT NULL DEFAULT 'edits',
    ADD COLUMN IF NOT EXISTS "delivery" TEXT NOT NULL DEFAULT 'pr',
    ADD COLUMN IF NOT EXISTS "nextRunAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "checkBackAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "checkBackNote" TEXT,
    ADD COLUMN IF NOT EXISTS "failures" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "leaseUntil" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "leaseRunId" UUID,
    ADD COLUMN IF NOT EXISTS "hookPublicId" TEXT,
    ADD COLUMN IF NOT EXISTS "hookSecret" BYTEA,
    ADD COLUMN IF NOT EXISTS "hookNonce" BYTEA,
    ADD COLUMN IF NOT EXISTS "hookKeyId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "PolarAgent_hookPublicId_key" ON "PolarAgent"("hookPublicId");
CREATE INDEX IF NOT EXISTS "PolarAgent_alwaysOn_paused_nextRunAt_idx" ON "PolarAgent"("alwaysOn", "paused", "nextRunAt");
CREATE INDEX IF NOT EXISTS "PolarAgent_checkBackAt_idx" ON "PolarAgent"("checkBackAt");
CREATE INDEX IF NOT EXISTS "PolarAgent_eventNames_idx" ON "PolarAgent" USING GIN ("eventNames");

CREATE TABLE IF NOT EXISTS "PolarAgentRun" (
    "id" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "trigger" TEXT NOT NULL,
    "input" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "notBefore" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "threadId" UUID,
    "sessionId" UUID,
    "summary" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "seenAt" TIMESTAMP(3),
    "dedupeKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "PolarAgentRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PolarAgentRun_dedupeKey_key" ON "PolarAgentRun"("dedupeKey");
CREATE INDEX IF NOT EXISTS "PolarAgentRun_agentId_userId_createdAt_idx" ON "PolarAgentRun"("agentId", "userId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "PolarAgentRun_agentId_status_idx" ON "PolarAgentRun"("agentId", "status");
CREATE INDEX IF NOT EXISTS "PolarAgentRun_status_notBefore_idx" ON "PolarAgentRun"("status", "notBefore");
CREATE INDEX IF NOT EXISTS "PolarAgentRun_userId_seenAt_idx" ON "PolarAgentRun"("userId", "seenAt");
ALTER TABLE "PolarAgentRun" DROP CONSTRAINT IF EXISTS "PolarAgentRun_agentId_fkey";
ALTER TABLE "PolarAgentRun" ADD CONSTRAINT "PolarAgentRun_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentRun" DROP CONSTRAINT IF EXISTS "PolarAgentRun_userId_fkey";
ALTER TABLE "PolarAgentRun" ADD CONSTRAINT "PolarAgentRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PolarAgentNote" (
    "id" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarAgentNote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PolarAgentNote_agentId_userId_name_key" ON "PolarAgentNote"("agentId", "userId", "name");
CREATE INDEX IF NOT EXISTS "PolarAgentNote_agentId_userId_updatedAt_idx" ON "PolarAgentNote"("agentId", "userId", "updatedAt" DESC);
ALTER TABLE "PolarAgentNote" DROP CONSTRAINT IF EXISTS "PolarAgentNote_agentId_fkey";
ALTER TABLE "PolarAgentNote" ADD CONSTRAINT "PolarAgentNote_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentNote" DROP CONSTRAINT IF EXISTS "PolarAgentNote_userId_fkey";
ALTER TABLE "PolarAgentNote" ADD CONSTRAINT "PolarAgentNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PolarAgentApproval" (
    "id" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tool" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "result" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),

    CONSTRAINT "PolarAgentApproval_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PolarAgentApproval_agentId_userId_status_idx" ON "PolarAgentApproval"("agentId", "userId", "status");
CREATE INDEX IF NOT EXISTS "PolarAgentApproval_userId_status_idx" ON "PolarAgentApproval"("userId", "status");
CREATE INDEX IF NOT EXISTS "PolarAgentApproval_runId_idx" ON "PolarAgentApproval"("runId");
ALTER TABLE "PolarAgentApproval" DROP CONSTRAINT IF EXISTS "PolarAgentApproval_agentId_fkey";
ALTER TABLE "PolarAgentApproval" ADD CONSTRAINT "PolarAgentApproval_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentApproval" DROP CONSTRAINT IF EXISTS "PolarAgentApproval_runId_fkey";
ALTER TABLE "PolarAgentApproval" ADD CONSTRAINT "PolarAgentApproval_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PolarAgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentApproval" DROP CONSTRAINT IF EXISTS "PolarAgentApproval_userId_fkey";
ALTER TABLE "PolarAgentApproval" ADD CONSTRAINT "PolarAgentApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PolarAgentGrant" (
    "id" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "principalType" TEXT NOT NULL,
    "principalId" UUID NOT NULL,
    "level" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarAgentGrant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PolarAgentGrant_agentId_principalType_principalId_key" ON "PolarAgentGrant"("agentId", "principalType", "principalId");
CREATE INDEX IF NOT EXISTS "PolarAgentGrant_principalType_principalId_idx" ON "PolarAgentGrant"("principalType", "principalId");
ALTER TABLE "PolarAgentGrant" DROP CONSTRAINT IF EXISTS "PolarAgentGrant_agentId_fkey";
ALTER TABLE "PolarAgentGrant" ADD CONSTRAINT "PolarAgentGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
