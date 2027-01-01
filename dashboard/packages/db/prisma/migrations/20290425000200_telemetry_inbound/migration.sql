ALTER TABLE "TelemetryProject" ADD COLUMN IF NOT EXISTS "inboundFilters" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "TelemetryProject" ADD COLUMN IF NOT EXISTS "monthlyQuota" INTEGER;

CREATE TABLE IF NOT EXISTS "TelemetryTally" (
    "projectId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "TelemetryTally_pkey" PRIMARY KEY ("projectId", "day", "kind"),
    CONSTRAINT "TelemetryTally_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
