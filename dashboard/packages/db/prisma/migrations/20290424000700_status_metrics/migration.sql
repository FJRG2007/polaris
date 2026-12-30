-- Status page metrics and their points. Additive only.
CREATE TABLE IF NOT EXISTS "StatusMetric" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '',
    "calc" TEXT NOT NULL DEFAULT 'average',
    "decimals" INTEGER NOT NULL DEFAULT 0,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "period" TEXT NOT NULL DEFAULT 'day',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusMetric_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StatusMetric_pageId_idx" ON "StatusMetric"("pageId");
ALTER TABLE "StatusMetric" DROP CONSTRAINT IF EXISTS "StatusMetric_pageId_fkey";
ALTER TABLE "StatusMetric" ADD CONSTRAINT "StatusMetric_pageId_fkey"
    FOREIGN KEY ("pageId") REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "StatusMetricPoint" (
    "metricId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "sum" DOUBLE PRECISION NOT NULL,
    "count" INTEGER NOT NULL,
    CONSTRAINT "StatusMetricPoint_pkey" PRIMARY KEY ("metricId", "at")
);
CREATE INDEX IF NOT EXISTS "StatusMetricPoint_at_idx" ON "StatusMetricPoint"("at");
ALTER TABLE "StatusMetricPoint" DROP CONSTRAINT IF EXISTS "StatusMetricPoint_metricId_fkey";
ALTER TABLE "StatusMetricPoint" ADD CONSTRAINT "StatusMetricPoint_metricId_fkey"
    FOREIGN KEY ("metricId") REFERENCES "StatusMetric"("id") ON DELETE CASCADE ON UPDATE CASCADE;
