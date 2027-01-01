-- Questions a site asks its visitors, and what they answered. Safe to run twice.
CREATE TABLE IF NOT EXISTS "AnalyticsSurvey" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "definition" TEXT NOT NULL,
    "shown" INTEGER NOT NULL DEFAULT 0,
    "dismissed" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsSurvey_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "AnalyticsSurveyAnswer" (
    "id" UUID NOT NULL,
    "surveyId" UUID NOT NULL,
    "sessionId" TEXT,
    "at" TIMESTAMP(3) NOT NULL,
    "path" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "answers" TEXT NOT NULL,

    CONSTRAINT "AnalyticsSurveyAnswer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AnalyticsSurvey_siteId_state_idx" ON "AnalyticsSurvey"("siteId", "state");
CREATE INDEX IF NOT EXISTS "AnalyticsSurveyAnswer_surveyId_at_id_idx" ON "AnalyticsSurveyAnswer"("surveyId", "at", "id");
CREATE INDEX IF NOT EXISTS "AnalyticsSurveyAnswer_sessionId_idx" ON "AnalyticsSurveyAnswer"("sessionId");

DO $$ BEGIN
    ALTER TABLE "AnalyticsSurvey" ADD CONSTRAINT "AnalyticsSurvey_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "AnalyticsSurveyAnswer" ADD CONSTRAINT "AnalyticsSurveyAnswer_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "AnalyticsSurvey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "AnalyticsSurveyAnswer" ADD CONSTRAINT "AnalyticsSurveyAnswer_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AnalyticsSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
