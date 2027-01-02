-- Finished workflow runs and jobs, notices already raised and test results, for
-- the Runners insight screens.
CREATE TABLE IF NOT EXISTS "RunnerHistoryRun" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "runId" BIGINT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "workflow" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "actor" TEXT,
    "conclusion" TEXT NOT NULL,
    "queuedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    CONSTRAINT "RunnerHistoryRun_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerHistoryRun_repoKey_runId_attempt_key" ON "RunnerHistoryRun"("repoKey", "runId", "attempt");
CREATE INDEX IF NOT EXISTS "RunnerHistoryRun_repoKey_startedAt_idx" ON "RunnerHistoryRun"("repoKey", "startedAt");
CREATE INDEX IF NOT EXISTS "RunnerHistoryRun_repoKey_workflow_branch_startedAt_idx" ON "RunnerHistoryRun"("repoKey", "workflow", "branch", "startedAt");
CREATE INDEX IF NOT EXISTS "RunnerHistoryRun_endedAt_idx" ON "RunnerHistoryRun"("endedAt");
CREATE TABLE IF NOT EXISTS "RunnerHistoryJob" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "jobId" BIGINT NOT NULL,
    "runId" BIGINT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "workflow" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "conclusion" TEXT NOT NULL,
    "own" BOOLEAN NOT NULL,
    "queuedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "waitMs" INTEGER NOT NULL,
    CONSTRAINT "RunnerHistoryJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerHistoryJob_repoKey_jobId_key" ON "RunnerHistoryJob"("repoKey", "jobId");
CREATE INDEX IF NOT EXISTS "RunnerHistoryJob_repoKey_startedAt_idx" ON "RunnerHistoryJob"("repoKey", "startedAt");
CREATE INDEX IF NOT EXISTS "RunnerHistoryJob_endedAt_idx" ON "RunnerHistoryJob"("endedAt");
CREATE TABLE IF NOT EXISTS "RunnerHistoryState" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "doneAt" TIMESTAMP(3),
    CONSTRAINT "RunnerHistoryState_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerHistoryState_repoKey_key" ON "RunnerHistoryState"("repoKey");
CREATE TABLE IF NOT EXISTS "RunnerNotice" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "runId" BIGINT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RunnerNotice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerNotice_repoKey_runId_attempt_kind_key" ON "RunnerNotice"("repoKey", "runId", "attempt", "kind");
CREATE INDEX IF NOT EXISTS "RunnerNotice_createdAt_idx" ON "RunnerNotice"("createdAt");
CREATE TABLE IF NOT EXISTS "RunnerTestScan" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "runId" BIGINT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "ranAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RunnerTestScan_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerTestScan_repoKey_runId_attempt_key" ON "RunnerTestScan"("repoKey", "runId", "attempt");
CREATE INDEX IF NOT EXISTS "RunnerTestScan_ranAt_idx" ON "RunnerTestScan"("ranAt");
CREATE TABLE IF NOT EXISTS "RunnerTestCase" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "runId" BIGINT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "sha" TEXT NOT NULL,
    "suite" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "message" TEXT,
    "ranAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RunnerTestCase_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "RunnerTestCase_repoKey_runId_attempt_idx" ON "RunnerTestCase"("repoKey", "runId", "attempt");
CREATE INDEX IF NOT EXISTS "RunnerTestCase_repoKey_suite_name_ranAt_idx" ON "RunnerTestCase"("repoKey", "suite", "name", "ranAt");
CREATE INDEX IF NOT EXISTS "RunnerTestCase_repoKey_sha_idx" ON "RunnerTestCase"("repoKey", "sha");
CREATE INDEX IF NOT EXISTS "RunnerTestCase_ranAt_idx" ON "RunnerTestCase"("ranAt");
