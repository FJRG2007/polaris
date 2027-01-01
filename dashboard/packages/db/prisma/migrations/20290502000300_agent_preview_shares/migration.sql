-- A link to one port of a Code session's preview that its owner hands to
-- somebody else. Only the hash of the link's secret is kept. Additive.
CREATE TABLE IF NOT EXISTS "AgentPreviewShare" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "port" INTEGER NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "passwordHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentPreviewShare_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "AgentPreviewShare_sessionId_createdAt_idx" ON "AgentPreviewShare"("sessionId", "createdAt");
CREATE INDEX IF NOT EXISTS "AgentPreviewShare_expiresAt_idx" ON "AgentPreviewShare"("expiresAt");
ALTER TABLE "AgentPreviewShare" DROP CONSTRAINT IF EXISTS "AgentPreviewShare_sessionId_fkey";
ALTER TABLE "AgentPreviewShare" ADD CONSTRAINT "AgentPreviewShare_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
