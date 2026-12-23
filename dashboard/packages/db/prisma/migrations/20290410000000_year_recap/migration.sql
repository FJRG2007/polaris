-- The year in review: one cached row a person a year, the opt-out, and the
-- indexes its counts read.
CREATE TABLE IF NOT EXISTS "YearRecap" (
    "userId" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "payload" JSONB NOT NULL,
    "archetype" TEXT NOT NULL,
    "claimedAt" TIMESTAMP(3),
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "YearRecap_pkey" PRIMARY KEY ("userId", "year")
);

ALTER TABLE "YearRecap" DROP CONSTRAINT IF EXISTS "YearRecap_userId_fkey";
ALTER TABLE "YearRecap" ADD CONSTRAINT "YearRecap_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "UserActivitySettings" ADD COLUMN IF NOT EXISTS "yearRecap" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "UserGameTime" ADD COLUMN IF NOT EXISTS "closedYear" INTEGER;
ALTER TABLE "UserGameTime" ADD COLUMN IF NOT EXISTS "closedSeconds" INTEGER;

CREATE INDEX IF NOT EXISTS "ChatMessage_authorId_createdAt_idx" ON "ChatMessage"("authorId", "createdAt");
DROP INDEX IF EXISTS "ChatMessage_authorId_idx";
CREATE INDEX IF NOT EXISTS "AgentRun_startedById_createdAt_idx" ON "AgentRun"("startedById", "createdAt");
CREATE INDEX IF NOT EXISTS "ChatReaction_userId_createdAt_idx" ON "ChatReaction"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "Deployment_triggeredById_createdAt_idx" ON "Deployment"("triggeredById", "createdAt");
