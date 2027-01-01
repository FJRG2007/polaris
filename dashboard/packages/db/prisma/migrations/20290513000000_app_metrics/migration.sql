CREATE TABLE IF NOT EXISTS "TelemetryMetric" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "overflowed" BOOLEAN NOT NULL DEFAULT false,
    "lastSeen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryMetric_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetryMetric_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "TelemetryMetric_projectId_name_key" ON "TelemetryMetric"("projectId", "name");
CREATE INDEX IF NOT EXISTS "TelemetryMetric_lastSeen_idx" ON "TelemetryMetric"("lastSeen");

CREATE TABLE IF NOT EXISTS "TelemetryMetricSeries" (
    "id" UUID NOT NULL,
    "metricId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "labels" JSONB NOT NULL DEFAULT '{}',
    "streams" JSONB NOT NULL DEFAULT '[]',
    "lastSeen" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryMetricSeries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetryMetricSeries_metricId_fkey" FOREIGN KEY ("metricId") REFERENCES "TelemetryMetric"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "TelemetryMetricSeries_metricId_key_key" ON "TelemetryMetricSeries"("metricId", "key");
CREATE INDEX IF NOT EXISTS "TelemetryMetricSeries_lastSeen_idx" ON "TelemetryMetricSeries"("lastSeen");

CREATE TABLE IF NOT EXISTS "TelemetryMetricPoint" (
    "seriesId" UUID NOT NULL,
    "grain" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "count" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "sum" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "min" DOUBLE PRECISION,
    "max" DOUBLE PRECISION,
    "hist" BIGINT[],
    CONSTRAINT "TelemetryMetricPoint_pkey" PRIMARY KEY ("seriesId", "grain", "at"),
    CONSTRAINT "TelemetryMetricPoint_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "TelemetryMetricSeries"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetryMetricPoint_grain_at_idx" ON "TelemetryMetricPoint"("grain", "at");

CREATE TABLE IF NOT EXISTS "TelemetryChart" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "board" TEXT NOT NULL DEFAULT '',
    "query" JSONB NOT NULL,
    "alertWhen" TEXT,
    "alertValue" DOUBLE PRECISION,
    "alertMinutes" INTEGER,
    "alertingSince" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryChart_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetryChart_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetryChart_projectId_createdAt_idx" ON "TelemetryChart"("projectId", "createdAt");
CREATE INDEX IF NOT EXISTS "TelemetryChart_alertWhen_id_idx" ON "TelemetryChart"("alertWhen", "id");
