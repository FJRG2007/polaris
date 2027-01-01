-- Compacting a long conversation on its own while the session sits idle.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "autoCompact" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "autoCompactedAt" TIMESTAMP(3);
