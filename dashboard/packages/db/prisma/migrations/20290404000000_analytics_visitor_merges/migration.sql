-- Visitors Analytics can merge by hand, and undo. Additive and safe to run twice.
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "originVisitorId" UUID;

CREATE TABLE IF NOT EXISTS "AnalyticsVisitorMerge" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "keptId" UUID NOT NULL,
    "droppedId" UUID NOT NULL,
    "droppedDistinctId" TEXT,
    "snapshot" TEXT NOT NULL,
    "createdBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "AnalyticsVisitorMerge_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AnalyticsVisitorMerge_siteId_keptId_idx" ON "AnalyticsVisitorMerge"("siteId", "keptId");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitorMerge_siteId_droppedDistinctId_idx" ON "AnalyticsVisitorMerge"("siteId", "droppedDistinctId");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitorMerge_siteId_createdAt_idx" ON "AnalyticsVisitorMerge"("siteId", "createdAt");

DO $$ BEGIN
    ALTER TABLE "AnalyticsVisitorMerge" ADD CONSTRAINT "AnalyticsVisitorMerge_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
