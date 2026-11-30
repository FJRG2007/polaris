-- Polar Code session lifecycle: tags, the failed-turn mark, child sessions,
-- scheduled tasks that run once or fire into an existing session, and signed
-- webhooks into a session. Every statement is safe to run twice.

-- Sessions: the starter's tags, the last turn's failure, who asked for it.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "turnFailedAt" TIMESTAMP(3);
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "spawnedById" UUID;
CREATE INDEX IF NOT EXISTS "AgentSession_tags_idx" ON "AgentSession" USING GIN ("tags");
CREATE INDEX IF NOT EXISTS "AgentSession_startedById_polarHiddenAt_idx" ON "AgentSession"("startedById", "polarHiddenAt");
CREATE INDEX IF NOT EXISTS "AgentSession_spawnedById_idx" ON "AgentSession"("spawnedById");

-- Scheduled tasks: personal (no repository when they fire into a session),
-- run once, named, with completion notices.
ALTER TABLE "AgentSessionSchedule" ALTER COLUMN "repoId" DROP NOT NULL;
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "runOnceAt" TIMESTAMP(3);
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "targetSessionId" UUID;
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "notify" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "endedReason" TEXT;
CREATE INDEX IF NOT EXISTS "AgentSessionSchedule_createdById_createdAt_idx" ON "AgentSessionSchedule"("createdById", "createdAt");
CREATE INDEX IF NOT EXISTS "AgentSessionSchedule_targetSessionId_idx" ON "AgentSessionSchedule"("targetSessionId");

ALTER TABLE "AgentSessionScheduleRun" ADD COLUMN IF NOT EXISTS "trigger" TEXT NOT NULL DEFAULT 'schedule';
ALTER TABLE "AgentSessionScheduleRun" ADD COLUMN IF NOT EXISTS "finishedAt" TIMESTAMP(3);
ALTER TABLE "AgentSessionScheduleRun" ADD COLUMN IF NOT EXISTS "outcome" TEXT;
CREATE INDEX IF NOT EXISTS "AgentSessionScheduleRun_sessionId_finishedAt_idx" ON "AgentSessionScheduleRun"("sessionId", "finishedAt");

-- Webhooks into a session, and the deliveries kept against replays.
CREATE TABLE IF NOT EXISTS "AgentSessionWebhook" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "publicId" TEXT NOT NULL,
    "encryptedSecret" BYTEA NOT NULL,
    "secretNonce" BYTEA NOT NULL,
    "secretKeyId" TEXT NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "lastDeliveredAt" TIMESTAMP(3),
    "deliveries" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentSessionWebhook_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AgentSessionWebhook_publicId_key" ON "AgentSessionWebhook"("publicId");
CREATE INDEX IF NOT EXISTS "AgentSessionWebhook_sessionId_idx" ON "AgentSessionWebhook"("sessionId");
CREATE INDEX IF NOT EXISTS "AgentSessionWebhook_ownerId_createdAt_idx" ON "AgentSessionWebhook"("ownerId", "createdAt");
ALTER TABLE "AgentSessionWebhook" DROP CONSTRAINT IF EXISTS "AgentSessionWebhook_sessionId_fkey";
ALTER TABLE "AgentSessionWebhook" ADD CONSTRAINT "AgentSessionWebhook_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "AgentSessionWebhookDelivery" (
    "id" UUID NOT NULL,
    "hookId" UUID NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentSessionWebhookDelivery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AgentSessionWebhookDelivery_hookId_deliveryId_key" ON "AgentSessionWebhookDelivery"("hookId", "deliveryId");
CREATE INDEX IF NOT EXISTS "AgentSessionWebhookDelivery_createdAt_idx" ON "AgentSessionWebhookDelivery"("createdAt");
ALTER TABLE "AgentSessionWebhookDelivery" DROP CONSTRAINT IF EXISTS "AgentSessionWebhookDelivery_hookId_fkey";
ALTER TABLE "AgentSessionWebhookDelivery" ADD CONSTRAINT "AgentSessionWebhookDelivery_hookId_fkey" FOREIGN KEY ("hookId") REFERENCES "AgentSessionWebhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
