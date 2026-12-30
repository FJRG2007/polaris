-- Model groups: an ordered list of models picked as one, with a monthly cap.
CREATE TABLE IF NOT EXISTS "PolarModelGroup" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'fallback',
    "members" JSONB NOT NULL,
    "monthlyUsd" DOUBLE PRECISION,
    "monthlyTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PolarModelGroup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PolarModelGroup_userId_idx" ON "PolarModelGroup"("userId");

ALTER TABLE "PolarModelGroup" DROP CONSTRAINT IF EXISTS "PolarModelGroup_userId_fkey";
ALTER TABLE "PolarModelGroup" ADD CONSTRAINT "PolarModelGroup_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "groupId" UUID;
CREATE INDEX IF NOT EXISTS "PolarUsage_groupId_createdAt_idx" ON "PolarUsage"("groupId", "createdAt");
