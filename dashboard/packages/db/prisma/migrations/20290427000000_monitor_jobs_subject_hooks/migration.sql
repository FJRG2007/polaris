-- Monitors: scheduled jobs and their runs. Webhooks: ones that belong to a thing
-- rather than a person.

ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "cron" TEXT NOT NULL DEFAULT '';
ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "timeZone" TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "runStartedAt" TIMESTAMP(3);
ALTER TABLE "StatusCheck" ADD COLUMN IF NOT EXISTS "missedFor" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "StatusRun" (
    "id" UUID NOT NULL,
    "checkId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "late" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER,
    CONSTRAINT "StatusRun_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StatusRun_checkId_fkey" FOREIGN KEY ("checkId")
        REFERENCES "StatusCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "StatusRun_checkId_at_idx" ON "StatusRun"("checkId", "at");
CREATE INDEX IF NOT EXISTS "StatusRun_at_idx" ON "StatusRun"("at");

ALTER TABLE "OutboundWebhook" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "OutboundWebhook" ADD COLUMN IF NOT EXISTS "subject" TEXT;
CREATE INDEX IF NOT EXISTS "OutboundWebhook_subject_idx" ON "OutboundWebhook"("subject");
