-- Status pages: scheduled job monitors and their runs, a page password, email
-- subscribers and per-page webhooks.

ALTER TABLE "StatusPage" ADD COLUMN IF NOT EXISTS "passwordHash" TEXT;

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

CREATE TABLE IF NOT EXISTS "StatusSubscriber" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "confirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusSubscriber_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StatusSubscriber_pageId_fkey" FOREIGN KEY ("pageId")
        REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "StatusSubscriber_token_key" ON "StatusSubscriber"("token");
CREATE UNIQUE INDEX IF NOT EXISTS "StatusSubscriber_pageId_email_key"
    ON "StatusSubscriber"("pageId", "email");
CREATE INDEX IF NOT EXISTS "StatusSubscriber_pageId_confirmedAt_idx"
    ON "StatusSubscriber"("pageId", "confirmedAt");
CREATE INDEX IF NOT EXISTS "StatusSubscriber_confirmedAt_createdAt_idx"
    ON "StatusSubscriber"("confirmedAt", "createdAt");

CREATE TABLE IF NOT EXISTS "StatusMail" (
    "id" UUID NOT NULL,
    "subscriberId" UUID NOT NULL,
    "eventKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusMail_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StatusMail_subscriberId_fkey" FOREIGN KEY ("subscriberId")
        REFERENCES "StatusSubscriber"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "StatusMail_subscriberId_eventKey_key"
    ON "StatusMail"("subscriberId", "eventKey");
CREATE INDEX IF NOT EXISTS "StatusMail_nextAttemptAt_idx" ON "StatusMail"("nextAttemptAt");
CREATE INDEX IF NOT EXISTS "StatusMail_createdAt_idx" ON "StatusMail"("createdAt");

ALTER TABLE "OutboundWebhook" ALTER COLUMN "userId" DROP NOT NULL;
ALTER TABLE "OutboundWebhook" ADD COLUMN IF NOT EXISTS "subject" TEXT;
CREATE INDEX IF NOT EXISTS "OutboundWebhook_subject_idx" ON "OutboundWebhook"("subject");
