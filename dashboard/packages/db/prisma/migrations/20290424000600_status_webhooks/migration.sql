-- Outgoing webhooks of status pages and their deliveries. Additive only.
ALTER TABLE "StatusComponent" ADD COLUMN IF NOT EXISTS "lastState" TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS "StatusWebhook" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastError" TEXT NOT NULL DEFAULT '',
    "lastSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusWebhook_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StatusWebhook_pageId_idx" ON "StatusWebhook"("pageId");
ALTER TABLE "StatusWebhook" DROP CONSTRAINT IF EXISTS "StatusWebhook_pageId_fkey";
ALTER TABLE "StatusWebhook" ADD CONSTRAINT "StatusWebhook_pageId_fkey"
    FOREIGN KEY ("pageId") REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "StatusHookDelivery" (
    "id" UUID NOT NULL,
    "webhookId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    CONSTRAINT "StatusHookDelivery_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StatusHookDelivery_doneAt_nextAt_idx" ON "StatusHookDelivery"("doneAt", "nextAt");
CREATE INDEX IF NOT EXISTS "StatusHookDelivery_webhookId_idx" ON "StatusHookDelivery"("webhookId");
ALTER TABLE "StatusHookDelivery" DROP CONSTRAINT IF EXISTS "StatusHookDelivery_webhookId_fkey";
ALTER TABLE "StatusHookDelivery" ADD CONSTRAINT "StatusHookDelivery_webhookId_fkey"
    FOREIGN KEY ("webhookId") REFERENCES "StatusWebhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
