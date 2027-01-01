-- Runs and jobs of workflows executed without GitHub Actions.
ALTER TABLE "RunnerEngineEvent" ADD COLUMN IF NOT EXISTS "facts" JSONB;
ALTER TABLE "RunnerEngineEvent" ADD COLUMN IF NOT EXISTS "plannedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "RunnerEngineEvent_plannedAt_idx" ON "RunnerEngineEvent"("plannedAt");

CREATE TABLE IF NOT EXISTS "RunnerEngineRun" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "workflow" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "context" JSONB NOT NULL,
    "number" INTEGER NOT NULL DEFAULT 1,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "result" TEXT,
    "reason" TEXT,
    "concurrencyGroup" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "RunnerEngineRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerEngineRun_repoKey_workflow_eventKey_sha_key" ON "RunnerEngineRun"("repoKey", "workflow", "eventKey", "sha");
CREATE INDEX IF NOT EXISTS "RunnerEngineRun_state_idx" ON "RunnerEngineRun"("state");
CREATE INDEX IF NOT EXISTS "RunnerEngineRun_createdAt_idx" ON "RunnerEngineRun"("createdAt");

CREATE TABLE IF NOT EXISTS "RunnerEngineJob" (
    "id" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "jobId" TEXT NOT NULL,
    "index" INTEGER NOT NULL DEFAULT 0,
    "name" TEXT NOT NULL,
    "matrix" JSONB,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "result" TEXT,
    "reason" TEXT,
    "allowFailure" BOOLEAN NOT NULL DEFAULT false,
    "outputs" JSONB,
    "concurrencyGroup" TEXT,
    "cancelRequestedAt" TIMESTAMP(3),
    "poolId" UUID,
    "hostId" UUID,
    "container" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "timeoutMinutes" INTEGER NOT NULL DEFAULT 360,
    "tokenValue" BYTEA,
    "tokenNonce" BYTEA,
    "tokenKeyId" TEXT,
    "log" TEXT,
    "claimedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "RunnerEngineJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerEngineJob_runId_jobId_index_key" ON "RunnerEngineJob"("runId", "jobId", "index");
CREATE INDEX IF NOT EXISTS "RunnerEngineJob_state_idx" ON "RunnerEngineJob"("state");
CREATE INDEX IF NOT EXISTS "RunnerEngineJob_poolId_claimedAt_idx" ON "RunnerEngineJob"("poolId", "claimedAt");

DO $$ BEGIN
    ALTER TABLE "RunnerEngineJob" ADD CONSTRAINT "RunnerEngineJob_runId_fkey" FOREIGN KEY ("runId") REFERENCES "RunnerEngineRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
