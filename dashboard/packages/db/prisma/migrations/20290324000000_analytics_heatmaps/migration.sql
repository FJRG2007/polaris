-- Heatmaps for Polaris Analytics: bucketed counts per page and window size, never
-- raw events. Additive and safe to run twice.

CREATE TABLE IF NOT EXISTS "AnalyticsHeatmapCell" (
    "siteId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "viewport" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "bx" INTEGER NOT NULL,
    "by" INTEGER NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "AnalyticsHeatmapCell_pkey" PRIMARY KEY ("siteId","path","viewport","kind","day","bx","by")
);

CREATE TABLE IF NOT EXISTS "AnalyticsHeatmapTarget" (
    "siteId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "viewport" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "hash" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "count" INTEGER NOT NULL,

    CONSTRAINT "AnalyticsHeatmapTarget_pkey" PRIMARY KEY ("siteId","path","viewport","day","hash")
);

CREATE TABLE IF NOT EXISTS "AnalyticsHeatmapPage" (
    "siteId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "viewport" TEXT NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "sample" TEXT NOT NULL,
    "height" INTEGER NOT NULL DEFAULT 0,
    "lastAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsHeatmapPage_pkey" PRIMARY KEY ("siteId","path","viewport")
);

CREATE INDEX IF NOT EXISTS "AnalyticsHeatmapCell_day_idx" ON "AnalyticsHeatmapCell"("day");
CREATE INDEX IF NOT EXISTS "AnalyticsHeatmapTarget_day_idx" ON "AnalyticsHeatmapTarget"("day");
CREATE INDEX IF NOT EXISTS "AnalyticsHeatmapPage_siteId_lastAt_idx" ON "AnalyticsHeatmapPage"("siteId", "lastAt");
CREATE INDEX IF NOT EXISTS "AnalyticsHeatmapPage_lastAt_idx" ON "AnalyticsHeatmapPage"("lastAt");

ALTER TABLE "AnalyticsHeatmapCell" DROP CONSTRAINT IF EXISTS "AnalyticsHeatmapCell_siteId_fkey";
ALTER TABLE "AnalyticsHeatmapCell" ADD CONSTRAINT "AnalyticsHeatmapCell_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AnalyticsHeatmapTarget" DROP CONSTRAINT IF EXISTS "AnalyticsHeatmapTarget_siteId_fkey";
ALTER TABLE "AnalyticsHeatmapTarget" ADD CONSTRAINT "AnalyticsHeatmapTarget_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AnalyticsHeatmapPage" DROP CONSTRAINT IF EXISTS "AnalyticsHeatmapPage_siteId_fkey";
ALTER TABLE "AnalyticsHeatmapPage" ADD CONSTRAINT "AnalyticsHeatmapPage_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
