CREATE TABLE IF NOT EXISTS "TelemetryTrace" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "traceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "service" TEXT NOT NULL DEFAULT '',
    "rooted" BOOLEAN NOT NULL DEFAULT false,
    "environment" TEXT,
    "release" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" DOUBLE PRECISION NOT NULL,
    "spanCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TelemetryTrace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "TelemetryTracePart" (
    "id" UUID NOT NULL,
    "traceId" UUID NOT NULL,
    "spans" JSONB NOT NULL,

    CONSTRAINT "TelemetryTracePart_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TelemetryTrace_projectId_traceId_key" ON "TelemetryTrace"("projectId", "traceId");
CREATE INDEX IF NOT EXISTS "TelemetryTrace_projectId_startedAt_idx" ON "TelemetryTrace"("projectId", "startedAt");
CREATE INDEX IF NOT EXISTS "TelemetryTrace_projectId_durationMs_idx" ON "TelemetryTrace"("projectId", "durationMs");
CREATE INDEX IF NOT EXISTS "TelemetryTracePart_traceId_idx" ON "TelemetryTracePart"("traceId");

DO $$ BEGIN
    ALTER TABLE "TelemetryTrace" ADD CONSTRAINT "TelemetryTrace_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "TelemetryTracePart" ADD CONSTRAINT "TelemetryTracePart_traceId_fkey" FOREIGN KEY ("traceId") REFERENCES "TelemetryTrace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
