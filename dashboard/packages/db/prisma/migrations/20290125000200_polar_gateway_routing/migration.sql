-- Polar gateway routing: hourly per-model stats the router ranks by, every
-- routed step's outcome, and the index a sticky turn reads its thread by.

CREATE TABLE IF NOT EXISTS "PolarRouteStat" (
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "successes" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "latencyMsSum" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "latencyCount" INTEGER NOT NULL DEFAULT 0,
    "ttftMsSum" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "ttftCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PolarRouteStat_pkey" PRIMARY KEY ("provider", "model", "hour")
);

CREATE INDEX IF NOT EXISTS "PolarRouteStat_hour_idx" ON "PolarRouteStat"("hour");

CREATE TABLE IF NOT EXISTS "PolarRouteOutcome" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "keyId" UUID,
    "kind" TEXT NOT NULL,
    "latencyMs" INTEGER,
    "surface" TEXT NOT NULL DEFAULT 'chat',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarRouteOutcome_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PolarRouteOutcome_userId_createdAt_idx" ON "PolarRouteOutcome"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "PolarRouteOutcome_createdAt_idx" ON "PolarRouteOutcome"("createdAt");

ALTER TABLE "PolarRouteOutcome" DROP CONSTRAINT IF EXISTS "PolarRouteOutcome_userId_fkey";
ALTER TABLE "PolarRouteOutcome" ADD CONSTRAINT "PolarRouteOutcome_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "PolarUsage_threadId_createdAt_idx" ON "PolarUsage"("threadId", "createdAt");
