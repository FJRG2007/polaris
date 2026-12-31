-- Always-on Polar agents: their triggers, runs, memory, approvals and sharing.
ALTER TABLE "PolarAgent"
    ADD COLUMN "alwaysOn" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "paused" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "pausedReason" TEXT,
    ADD COLUMN "avatar" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "triggers" JSONB,
    ADD COLUMN "eventNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "limits" JSONB,
    ADD COLUMN "codeRepoId" UUID,
    ADD COLUMN "codeMode" TEXT NOT NULL DEFAULT 'edits',
    ADD COLUMN "delivery" TEXT NOT NULL DEFAULT 'pr',
    ADD COLUMN "nextRunAt" TIMESTAMP(3),
    ADD COLUMN "checkBackAt" TIMESTAMP(3),
    ADD COLUMN "checkBackNote" TEXT,
    ADD COLUMN "failures" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "leaseUntil" TIMESTAMP(3),
    ADD COLUMN "leaseRunId" UUID,
    ADD COLUMN "hookPublicId" TEXT,
    ADD COLUMN "hookSecret" BYTEA,
    ADD COLUMN "hookNonce" BYTEA,
    ADD COLUMN "hookKeyId" TEXT;

CREATE UNIQUE INDEX "PolarAgent_hookPublicId_key" ON "PolarAgent"("hookPublicId");
CREATE INDEX "PolarAgent_alwaysOn_paused_nextRunAt_idx" ON "PolarAgent"("alwaysOn", "paused", "nextRunAt");
CREATE INDEX "PolarAgent_checkBackAt_idx" ON "PolarAgent"("checkBackAt");
CREATE INDEX "PolarAgent_eventNames_idx" ON "PolarAgent" USING GIN ("eventNames");

CREATE TABLE "PolarAgentRun" (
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
CREATE UNIQUE INDEX "PolarAgentRun_dedupeKey_key" ON "PolarAgentRun"("dedupeKey");
CREATE INDEX "PolarAgentRun_agentId_userId_createdAt_idx" ON "PolarAgentRun"("agentId", "userId", "createdAt" DESC);
CREATE INDEX "PolarAgentRun_agentId_status_idx" ON "PolarAgentRun"("agentId", "status");
CREATE INDEX "PolarAgentRun_status_notBefore_idx" ON "PolarAgentRun"("status", "notBefore");
CREATE INDEX "PolarAgentRun_userId_seenAt_idx" ON "PolarAgentRun"("userId", "seenAt");
ALTER TABLE "PolarAgentRun" ADD CONSTRAINT "PolarAgentRun_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentRun" ADD CONSTRAINT "PolarAgentRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PolarAgentNote" (
    "id" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarAgentNote_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolarAgentNote_agentId_userId_name_key" ON "PolarAgentNote"("agentId", "userId", "name");
CREATE INDEX "PolarAgentNote_agentId_userId_updatedAt_idx" ON "PolarAgentNote"("agentId", "userId", "updatedAt" DESC);
ALTER TABLE "PolarAgentNote" ADD CONSTRAINT "PolarAgentNote_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentNote" ADD CONSTRAINT "PolarAgentNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PolarAgentApproval" (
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
CREATE INDEX "PolarAgentApproval_agentId_userId_status_idx" ON "PolarAgentApproval"("agentId", "userId", "status");
CREATE INDEX "PolarAgentApproval_userId_status_idx" ON "PolarAgentApproval"("userId", "status");
CREATE INDEX "PolarAgentApproval_runId_idx" ON "PolarAgentApproval"("runId");
ALTER TABLE "PolarAgentApproval" ADD CONSTRAINT "PolarAgentApproval_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentApproval" ADD CONSTRAINT "PolarAgentApproval_runId_fkey" FOREIGN KEY ("runId") REFERENCES "PolarAgentRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarAgentApproval" ADD CONSTRAINT "PolarAgentApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PolarAgentGrant" (
    "id" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "principalType" TEXT NOT NULL,
    "principalId" UUID NOT NULL,
    "level" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarAgentGrant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolarAgentGrant_agentId_principalType_principalId_key" ON "PolarAgentGrant"("agentId", "principalType", "principalId");
CREATE INDEX "PolarAgentGrant_principalType_principalId_idx" ON "PolarAgentGrant"("principalType", "principalId");
ALTER TABLE "PolarAgentGrant" ADD CONSTRAINT "PolarAgentGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
