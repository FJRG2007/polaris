-- Account > Sessions grouped by physical device (lib/device-sessions/device-registry).
-- Additive and rerunnable: three new tables and one nullable column. Existing
-- sessions are resolved to a device the first time their account's list is read,
-- and every new session as it is created, so nothing is lost by backfilling late.
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "deviceId" UUID;
CREATE INDEX IF NOT EXISTS "SessionState_deviceId_idx" ON "SessionState"("deviceId");

CREATE TABLE IF NOT EXISTS "SessionDevice" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "label" TEXT,
    "os" TEXT,
    "osVersion" TEXT,
    "browsers" TEXT NOT NULL DEFAULT ' ',
    "apps" TEXT NOT NULL DEFAULT ' ',
    "countries" TEXT NOT NULL DEFAULT ' ',
    "search" TEXT NOT NULL DEFAULT '',
    "facts" JSONB NOT NULL DEFAULT '{}',
    "live" BOOLEAN NOT NULL DEFAULT true,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SessionDevice_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SessionDevice_userId_live_lastSeenAt_idx" ON "SessionDevice"("userId", "live", "lastSeenAt");

CREATE TABLE IF NOT EXISTS "SessionDeviceProof" (
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "deviceId" UUID NOT NULL,
    CONSTRAINT "SessionDeviceProof_pkey" PRIMARY KEY ("userId", "kind", "value")
);
CREATE INDEX IF NOT EXISTS "SessionDeviceProof_deviceId_idx" ON "SessionDeviceProof"("deviceId");

CREATE TABLE IF NOT EXISTS "SessionDeviceAddress" (
    "id" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "ip" TEXT NOT NULL,
    "country" TEXT,
    "movedFrom" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SessionDeviceAddress_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SessionDeviceAddress_deviceId_ip_key" ON "SessionDeviceAddress"("deviceId", "ip");
CREATE INDEX IF NOT EXISTS "SessionDeviceAddress_deviceId_lastSeenAt_idx" ON "SessionDeviceAddress"("deviceId", "lastSeenAt");

DO $$ BEGIN
    ALTER TABLE "SessionDevice" ADD CONSTRAINT "SessionDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "SessionDeviceProof" ADD CONSTRAINT "SessionDeviceProof_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "SessionDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "SessionDeviceAddress" ADD CONSTRAINT "SessionDeviceAddress_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "SessionDevice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
