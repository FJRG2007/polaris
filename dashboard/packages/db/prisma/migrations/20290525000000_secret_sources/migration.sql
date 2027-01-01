-- Variable groups whose values are kept in a secret manager.
CREATE TABLE IF NOT EXISTS "VariableGroupSource" (
    "groupId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "config" TEXT NOT NULL,
    "redeploy" BOOLEAN NOT NULL DEFAULT false,
    "userId" UUID,
    "version" INTEGER NOT NULL DEFAULT 0,
    "keys" TEXT NOT NULL DEFAULT '[]',
    "byHand" TEXT NOT NULL DEFAULT '[]',
    "unusable" TEXT NOT NULL DEFAULT '[]',
    "syncedAt" TIMESTAMP(3),
    "triedAt" TIMESTAMP(3),
    "problem" TEXT,
    CONSTRAINT "VariableGroupSource_pkey" PRIMARY KEY ("groupId"),
    CONSTRAINT "VariableGroupSource_groupId_fkey" FOREIGN KEY ("groupId")
        REFERENCES "VariableGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "VariableGroupSource_userId_fkey" FOREIGN KEY ("userId")
        REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "VariableGroupSource_triedAt_idx" ON "VariableGroupSource"("triedAt");
CREATE INDEX IF NOT EXISTS "VariableGroupSource_userId_idx" ON "VariableGroupSource"("userId");
