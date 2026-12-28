-- One row per stretch a router's internet line was down. Additive only.
CREATE TABLE IF NOT EXISTS "RouterLineOutage" (
    "id" UUID NOT NULL,
    "routerId" TEXT NOT NULL,
    "line" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "RouterLineOutage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RouterLineOutage_routerId_startedAt_idx" ON "RouterLineOutage"("routerId", "startedAt");

CREATE INDEX IF NOT EXISTS "RouterLineOutage_endedAt_idx" ON "RouterLineOutage"("endedAt");
