-- Visitor profiles for Analytics, and the device and viewport columns a visit
-- gains. Additive and safe to run twice.

-- CreateTable
CREATE TABLE IF NOT EXISTS "AnalyticsVisitor" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "visitorKey" TEXT,
    "distinctId" TEXT,
    "email" TEXT,
    "traits" TEXT NOT NULL DEFAULT '{}',
    "country" TEXT,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsVisitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AnalyticsVisitorKey" (
    "siteId" UUID NOT NULL,
    "visitorKey" TEXT NOT NULL,
    "visitorId" UUID NOT NULL,

    CONSTRAINT "AnalyticsVisitorKey_pkey" PRIMARY KEY ("siteId", "visitorKey")
);

-- AlterTable
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "visitorKey" TEXT;
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "visitorId" UUID;
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "deviceBrand" TEXT;
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "deviceModel" TEXT;
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "viewport" TEXT;
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "pixelRatio" DOUBLE PRECISION;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AnalyticsVisitor_siteId_distinctId_key" ON "AnalyticsVisitor"("siteId", "distinctId");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitor_siteId_lastSeen_idx" ON "AnalyticsVisitor"("siteId", "lastSeen");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitor_siteId_firstSeen_idx" ON "AnalyticsVisitor"("siteId", "firstSeen");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitor_siteId_email_idx" ON "AnalyticsVisitor"("siteId", "email");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitor_siteId_visitorKey_idx" ON "AnalyticsVisitor"("siteId", "visitorKey");
CREATE INDEX IF NOT EXISTS "AnalyticsVisitorKey_visitorId_idx" ON "AnalyticsVisitorKey"("visitorId");
CREATE INDEX IF NOT EXISTS "AnalyticsSession_siteId_visitorId_idx" ON "AnalyticsSession"("siteId", "visitorId");
CREATE INDEX IF NOT EXISTS "AnalyticsSession_siteId_visitorKey_idx" ON "AnalyticsSession"("siteId", "visitorKey");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "AnalyticsVisitor" ADD CONSTRAINT "AnalyticsVisitor_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "AnalyticsVisitorKey" ADD CONSTRAINT "AnalyticsVisitorKey_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "AnalyticsVisitor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "AnalyticsSession" ADD CONSTRAINT "AnalyticsSession_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "AnalyticsVisitor"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
