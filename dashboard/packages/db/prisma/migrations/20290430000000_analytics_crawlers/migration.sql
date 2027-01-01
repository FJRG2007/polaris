CREATE TABLE IF NOT EXISTS "AnalyticsCrawlerDay" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "day" TIMESTAMP(3) NOT NULL,
    "agent" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "reads" INTEGER NOT NULL DEFAULT 0,
    "blocked" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AnalyticsCrawlerDay_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AnalyticsCrawlerDay_siteId_day_agent_path_key" ON "AnalyticsCrawlerDay"("siteId", "day", "agent", "path");
CREATE INDEX IF NOT EXISTS "AnalyticsCrawlerDay_day_idx" ON "AnalyticsCrawlerDay"("day");

DO $$ BEGIN
    ALTER TABLE "AnalyticsCrawlerDay" ADD CONSTRAINT "AnalyticsCrawlerDay_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
