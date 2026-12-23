-- Security findings of code review: scans, findings and their history.
CREATE TABLE IF NOT EXISTS "CodeSecurityScan" (
    "id" UUID NOT NULL,
    "repoId" UUID NOT NULL,
    "runId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "prNumber" INTEGER,
    "headSha" TEXT,
    "baseSha" TEXT,
    "riskLevel" TEXT,
    "riskReason" TEXT,
    "attackSurface" JSONB,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodeSecurityScan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CodeSecurityFinding" (
    "id" UUID NOT NULL,
    "repoId" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "severityRank" INTEGER NOT NULL,
    "reachability" TEXT NOT NULL,
    "exploitability" TEXT NOT NULL,
    "cwe" INTEGER,
    "path" TEXT NOT NULL,
    "line" INTEGER NOT NULL,
    "attackPath" JSONB,
    "blastRadius" JSONB,
    "suggestedFix" TEXT,
    "fixPrompt" TEXT NOT NULL,
    "evidence" TEXT NOT NULL,
    "headSha" TEXT,
    "prNumber" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'open',
    "dismissReason" TEXT,
    "dismissNote" TEXT,
    "dismissedById" UUID,
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodeSecurityFinding_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "CodeSecurityFindingEvent" (
    "id" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "actorId" UUID,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodeSecurityFindingEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CodeSecurityScan_runId_key" ON "CodeSecurityScan"("runId");
CREATE INDEX IF NOT EXISTS "CodeSecurityScan_repoId_scope_createdAt_idx" ON "CodeSecurityScan"("repoId", "scope", "createdAt");
CREATE INDEX IF NOT EXISTS "CodeSecurityScan_repoId_prNumber_createdAt_idx" ON "CodeSecurityScan"("repoId", "prNumber", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "CodeSecurityFinding_repoId_fingerprint_key" ON "CodeSecurityFinding"("repoId", "fingerprint");
CREATE INDEX IF NOT EXISTS "CodeSecurityFinding_repoId_status_severityRank_id_idx" ON "CodeSecurityFinding"("repoId", "status", "severityRank", "id");
CREATE INDEX IF NOT EXISTS "CodeSecurityFinding_repoId_category_status_idx" ON "CodeSecurityFinding"("repoId", "category", "status");
CREATE INDEX IF NOT EXISTS "CodeSecurityFinding_repoId_reachability_status_idx" ON "CodeSecurityFinding"("repoId", "reachability", "status");
CREATE INDEX IF NOT EXISTS "CodeSecurityFinding_status_severityRank_id_idx" ON "CodeSecurityFinding"("status", "severityRank", "id");
CREATE INDEX IF NOT EXISTS "CodeSecurityFinding_repoId_firstSeenAt_idx" ON "CodeSecurityFinding"("repoId", "firstSeenAt");
CREATE INDEX IF NOT EXISTS "CodeSecurityFinding_repoId_statusChangedAt_idx" ON "CodeSecurityFinding"("repoId", "statusChangedAt");
CREATE INDEX IF NOT EXISTS "CodeSecurityFindingEvent_findingId_createdAt_idx" ON "CodeSecurityFindingEvent"("findingId", "createdAt");

DO $$ BEGIN
    ALTER TABLE "CodeSecurityScan" ADD CONSTRAINT "CodeSecurityScan_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "AgentRepo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
    ALTER TABLE "CodeSecurityFinding" ADD CONSTRAINT "CodeSecurityFinding_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "AgentRepo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
    ALTER TABLE "CodeSecurityFindingEvent" ADD CONSTRAINT "CodeSecurityFindingEvent_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "CodeSecurityFinding"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
