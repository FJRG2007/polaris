-- Security findings of code review: scans, findings and their history.
CREATE TABLE "SecurityScan" (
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

    CONSTRAINT "SecurityScan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SecurityFinding" (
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

    CONSTRAINT "SecurityFinding_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SecurityFindingEvent" (
    "id" UUID NOT NULL,
    "findingId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "actorId" UUID,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecurityFindingEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SecurityScan_runId_key" ON "SecurityScan"("runId");
CREATE INDEX "SecurityScan_repoId_scope_createdAt_idx" ON "SecurityScan"("repoId", "scope", "createdAt");
CREATE INDEX "SecurityScan_repoId_prNumber_createdAt_idx" ON "SecurityScan"("repoId", "prNumber", "createdAt");
CREATE UNIQUE INDEX "SecurityFinding_repoId_fingerprint_key" ON "SecurityFinding"("repoId", "fingerprint");
CREATE INDEX "SecurityFinding_repoId_status_severityRank_id_idx" ON "SecurityFinding"("repoId", "status", "severityRank", "id");
CREATE INDEX "SecurityFinding_repoId_category_status_idx" ON "SecurityFinding"("repoId", "category", "status");
CREATE INDEX "SecurityFinding_repoId_reachability_status_idx" ON "SecurityFinding"("repoId", "reachability", "status");
CREATE INDEX "SecurityFinding_status_severityRank_id_idx" ON "SecurityFinding"("status", "severityRank", "id");
CREATE INDEX "SecurityFinding_repoId_firstSeenAt_idx" ON "SecurityFinding"("repoId", "firstSeenAt");
CREATE INDEX "SecurityFinding_repoId_statusChangedAt_idx" ON "SecurityFinding"("repoId", "statusChangedAt");
CREATE INDEX "SecurityFindingEvent_findingId_createdAt_idx" ON "SecurityFindingEvent"("findingId", "createdAt");

ALTER TABLE "SecurityScan" ADD CONSTRAINT "SecurityScan_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "AgentRepo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SecurityFinding" ADD CONSTRAINT "SecurityFinding_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "AgentRepo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SecurityFindingEvent" ADD CONSTRAINT "SecurityFindingEvent_findingId_fkey" FOREIGN KEY ("findingId") REFERENCES "SecurityFinding"("id") ON DELETE CASCADE ON UPDATE CASCADE;
