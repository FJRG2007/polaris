ALTER TABLE "TelemetryIssue" ADD COLUMN IF NOT EXISTS "firstRelease" TEXT;

-- Issues that already exist take the release of their oldest kept event.
UPDATE "TelemetryIssue" i SET "firstRelease" = e."release"
FROM (
    SELECT DISTINCT ON ("issueId") "issueId", "release"
    FROM "TelemetryEvent" WHERE "release" IS NOT NULL
    ORDER BY "issueId", "at" ASC
) e
WHERE i."id" = e."issueId" AND i."firstRelease" IS NULL;

CREATE INDEX IF NOT EXISTS "TelemetryIssue_projectId_firstRelease_idx" ON "TelemetryIssue"("projectId", "firstRelease");
CREATE INDEX IF NOT EXISTS "TelemetryIssue_projectId_resolvedInRelease_idx" ON "TelemetryIssue"("projectId", "resolvedInRelease");

CREATE TABLE IF NOT EXISTS "TelemetrySessionDay" (
    "projectId" UUID NOT NULL,
    "release" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,
    "crashed" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "TelemetrySessionDay_pkey" PRIMARY KEY ("projectId", "release", "day"),
    CONSTRAINT "TelemetrySessionDay_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "TelemetrySessionUser" (
    "projectId" UUID NOT NULL,
    "release" TEXT NOT NULL,
    "userHash" TEXT NOT NULL,
    "crashed" BOOLEAN NOT NULL DEFAULT false,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetrySessionUser_pkey" PRIMARY KEY ("projectId", "release", "userHash"),
    CONSTRAINT "TelemetrySessionUser_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetrySessionUser_projectId_at_idx" ON "TelemetrySessionUser"("projectId", "at");
