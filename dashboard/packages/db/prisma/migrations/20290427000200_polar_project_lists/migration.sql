-- A Polar project can be about a repository, which lists its Code sessions with
-- its chats, and a Code session can be pinned. Additive.
ALTER TABLE "PolarProject" ADD COLUMN "repo" TEXT NOT NULL DEFAULT '';
ALTER TABLE "AgentSession" ADD COLUMN "polarPinnedAt" TIMESTAMP(3);
CREATE INDEX "AgentSession_startedById_polarPinnedAt_idx" ON "AgentSession"("startedById", "polarPinnedAt");
