-- Scheduled tasks started by events, their inbox, and goals that rest until
-- something happens. Additive and safe to run again.
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "events" JSONB;
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "eventNames" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "pendingAt" TIMESTAMP(3);
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "extraRepoIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "archiveEmpty" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "AgentSessionSchedule_pendingAt_idx" ON "AgentSessionSchedule"("pendingAt");
CREATE INDEX IF NOT EXISTS "AgentSessionSchedule_eventNames_idx" ON "AgentSessionSchedule" USING GIN ("eventNames");

CREATE TABLE IF NOT EXISTS "AgentSessionScheduleEvent" (
    "id" UUID NOT NULL,
    "scheduleId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentSessionScheduleEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AgentSessionScheduleEvent_scheduleId_fkey" FOREIGN KEY ("scheduleId")
        REFERENCES "AgentSessionSchedule"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "AgentSessionScheduleEvent_scheduleId_key_key" ON "AgentSessionScheduleEvent"("scheduleId", "key");

-- Runs from before the inbox existed are not news: the column arrives already
-- read for them, and only once, so running this again marks nothing.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'AgentSessionScheduleRun' AND column_name = 'seenAt'
    ) THEN
        ALTER TABLE "AgentSessionScheduleRun" ADD COLUMN IF NOT EXISTS "seenAt" TIMESTAMP(3);
        UPDATE "AgentSessionScheduleRun" SET "seenAt" = CURRENT_TIMESTAMP;
    END IF;
END $$;
ALTER TABLE "AgentSessionScheduleRun" ADD COLUMN IF NOT EXISTS "summary" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AgentSessionScheduleRun" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "goalWakeAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "AgentSession_goalWakeAt_idx" ON "AgentSession"("goalWakeAt");

ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "notices" JSONB;
