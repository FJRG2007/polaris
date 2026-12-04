-- Why Polaris ended a session, kept for the browser that held it so the sign-in
-- page can say so. Additive: a new table, nothing existing changes. Written to
-- be rerunnable.

-- CreateTable
CREATE TABLE IF NOT EXISTS "EndedSession" (
    "tokenHash" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "endedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EndedSession_pkey" PRIMARY KEY ("tokenHash")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EndedSession_userId_idx" ON "EndedSession"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EndedSession_endedAt_idx" ON "EndedSession"("endedAt");

-- AddForeignKey
ALTER TABLE "EndedSession" DROP CONSTRAINT IF EXISTS "EndedSession_userId_fkey";
ALTER TABLE "EndedSession" ADD CONSTRAINT "EndedSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
