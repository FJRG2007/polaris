-- Session replay for Polaris Analytics: one row per recording for the list and its
-- filters, one per flushed chunk for where the file went. The recording itself is
-- in the uploads storage. Additive and safe to run twice.

CREATE TABLE IF NOT EXISTS "AnalyticsReplay" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "sessionId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "lastAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "chunks" INTEGER NOT NULL DEFAULT 0,
    "events" INTEGER NOT NULL DEFAULT 0,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "rageClicks" INTEGER NOT NULL DEFAULT 0,
    "deadClicks" INTEGER NOT NULL DEFAULT 0,
    "customEvents" INTEGER NOT NULL DEFAULT 0,
    "pages" INTEGER NOT NULL DEFAULT 1,
    "entryPath" TEXT NOT NULL,
    "width" INTEGER NOT NULL DEFAULT 0,
    "height" INTEGER NOT NULL DEFAULT 0,
    "maskText" BOOLEAN NOT NULL DEFAULT false,
    "linked" BOOLEAN NOT NULL DEFAULT false,
    "country" TEXT,
    "browser" TEXT,
    "os" TEXT,
    "device" TEXT,
    "referrerKind" TEXT,
    "referrerSource" TEXT,

    CONSTRAINT "AnalyticsReplay_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AnalyticsReplayChunk" (
    "replayId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "connectionId" TEXT,
    "path" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "events" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnalyticsReplayChunk_pkey" PRIMARY KEY ("replayId","seq")
);

CREATE INDEX IF NOT EXISTS "AnalyticsReplay_siteId_startedAt_idx" ON "AnalyticsReplay"("siteId", "startedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_siteId_country_startedAt_idx" ON "AnalyticsReplay"("siteId", "country", "startedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_siteId_device_startedAt_idx" ON "AnalyticsReplay"("siteId", "device", "startedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_siteId_referrerSource_startedAt_idx" ON "AnalyticsReplay"("siteId", "referrerSource", "startedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_siteId_rageClicks_startedAt_idx" ON "AnalyticsReplay"("siteId", "rageClicks", "startedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_siteId_customEvents_startedAt_idx" ON "AnalyticsReplay"("siteId", "customEvents", "startedAt");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_sessionId_idx" ON "AnalyticsReplay"("sessionId");
CREATE INDEX IF NOT EXISTS "AnalyticsReplay_startedAt_idx" ON "AnalyticsReplay"("startedAt");

ALTER TABLE "AnalyticsReplay" DROP CONSTRAINT IF EXISTS "AnalyticsReplay_siteId_fkey";
ALTER TABLE "AnalyticsReplay" ADD CONSTRAINT "AnalyticsReplay_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AnalyticsReplayChunk" DROP CONSTRAINT IF EXISTS "AnalyticsReplayChunk_replayId_fkey";
ALTER TABLE "AnalyticsReplayChunk" ADD CONSTRAINT "AnalyticsReplayChunk_replayId_fkey" FOREIGN KEY ("replayId") REFERENCES "AnalyticsReplay"("id") ON DELETE CASCADE ON UPDATE CASCADE;
