CREATE TABLE IF NOT EXISTS "TelemetryIssueLink" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "issueId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryIssueLink_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetryIssueLink_issueId_fkey" FOREIGN KEY ("issueId")
        REFERENCES "TelemetryIssue"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "TelemetryIssueLink_issueId_url_key" ON "TelemetryIssueLink"("issueId", "url");
