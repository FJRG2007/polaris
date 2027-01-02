-- A Polar project can be about a repository, which lists its Code sessions with
-- its chats, and a Code session can be pinned. Additive.
ALTER TABLE "PolarProject" ADD COLUMN IF NOT EXISTS "repo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "polarPinnedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "AgentSession_startedById_polarPinnedAt_idx" ON "AgentSession"("startedById", "polarPinnedAt");
