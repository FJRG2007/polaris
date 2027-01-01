ALTER TABLE "TelemetryProject" ADD COLUMN IF NOT EXISTS "fingerprintRules" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "TelemetryProject" ADD COLUMN IF NOT EXISTS "ownershipRules" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "TelemetryEvent" ADD COLUMN IF NOT EXISTS "fingerprint" TEXT;
ALTER TABLE "TelemetryEvent" ADD COLUMN IF NOT EXISTS "userHash" TEXT;

CREATE TABLE IF NOT EXISTS "TelemetryIssueAlias" (
    "projectId" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "issueId" UUID NOT NULL,
    "type" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL,
    "culprit" TEXT NOT NULL DEFAULT '',
    "level" TEXT NOT NULL DEFAULT 'error',
    "timesSeen" INTEGER NOT NULL DEFAULT 0,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryIssueAlias_pkey" PRIMARY KEY ("projectId", "fingerprint"),
    CONSTRAINT "TelemetryIssueAlias_issueId_fkey" FOREIGN KEY ("issueId")
        REFERENCES "TelemetryIssue"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetryIssueAlias_issueId_idx" ON "TelemetryIssueAlias"("issueId");
