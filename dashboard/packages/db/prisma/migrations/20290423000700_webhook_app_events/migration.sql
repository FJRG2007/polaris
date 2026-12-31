-- Signed webhooks may be sent an app's own events, each once.
ALTER TABLE "OutboundWebhookDelivery" ADD COLUMN IF NOT EXISTS "dedupeKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "OutboundWebhookDelivery_webhookId_dedupeKey_key" ON "OutboundWebhookDelivery"("webhookId", "dedupeKey");
CREATE INDEX IF NOT EXISTS "OutboundWebhook_events_idx" ON "OutboundWebhook" USING GIN ("events");
