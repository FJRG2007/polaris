-- The names outside this network the dashboard connects to, and which are cut off.
CREATE TABLE IF NOT EXISTS "OutboundHost" (
    "host" TEXT NOT NULL,
    "firstAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "blockedAt" TIMESTAMP(3),

    CONSTRAINT "OutboundHost_pkey" PRIMARY KEY ("host")
);
CREATE INDEX IF NOT EXISTS "OutboundHost_lastAt_idx" ON "OutboundHost"("lastAt");
