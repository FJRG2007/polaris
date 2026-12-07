-- Remote desktops: network paths (how this Polaris reaches a computer it cannot
-- dial directly), one person's own way to a computer, the last reachability
-- check, and why a session ended without a desktop (BUG-0323). Additive: new
-- tables and nullable or defaulted columns; existing computers read as Direct and
-- unchecked, existing log rows as before. Rerunnable.
--
-- Reverse:
--   DROP TABLE IF EXISTS "RemoteComputerRoute";
--   ALTER TABLE "RemoteComputer" DROP COLUMN IF EXISTS "pathId", DROP COLUMN IF EXISTS "reachState", DROP COLUMN IF EXISTS "reachCheckedAt";
--   DROP TABLE IF EXISTS "RemoteNetworkPath";
--   ALTER TABLE "RemoteDesktopSession" DROP COLUMN IF EXISTS "reason", DROP COLUMN IF EXISTS "pathId", DROP COLUMN IF EXISTS "pathName", DROP COLUMN IF EXISTS "lastSeenAt";

-- CreateTable
CREATE TABLE IF NOT EXISTS "RemoteNetworkPath" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "ownerId" UUID,
    "orgId" UUID,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "encryptedSecret" BYTEA,
    "secretNonce" BYTEA,
    "secretKeyId" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemoteNetworkPath_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RemoteNetworkPath_scope_ownerId_idx" ON "RemoteNetworkPath"("scope", "ownerId");
CREATE INDEX IF NOT EXISTS "RemoteNetworkPath_scope_orgId_idx" ON "RemoteNetworkPath"("scope", "orgId");

ALTER TABLE "RemoteNetworkPath" DROP CONSTRAINT IF EXISTS "RemoteNetworkPath_ownerId_fkey";
ALTER TABLE "RemoteNetworkPath" ADD CONSTRAINT "RemoteNetworkPath_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RemoteNetworkPath" DROP CONSTRAINT IF EXISTS "RemoteNetworkPath_orgId_fkey";
ALTER TABLE "RemoteNetworkPath" ADD CONSTRAINT "RemoteNetworkPath_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "RemoteComputer" ADD COLUMN IF NOT EXISTS "pathId" UUID;
ALTER TABLE "RemoteComputer" ADD COLUMN IF NOT EXISTS "reachState" TEXT;
ALTER TABLE "RemoteComputer" ADD COLUMN IF NOT EXISTS "reachCheckedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "RemoteComputer_pathId_idx" ON "RemoteComputer"("pathId");

ALTER TABLE "RemoteComputer" DROP CONSTRAINT IF EXISTS "RemoteComputer_pathId_fkey";
ALTER TABLE "RemoteComputer" ADD CONSTRAINT "RemoteComputer_pathId_fkey" FOREIGN KEY ("pathId") REFERENCES "RemoteNetworkPath"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE IF NOT EXISTS "RemoteComputerRoute" (
    "userId" UUID NOT NULL,
    "computerId" UUID NOT NULL,
    "pathId" UUID NOT NULL,
    "reachState" TEXT,
    "reachCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RemoteComputerRoute_pkey" PRIMARY KEY ("userId", "computerId")
);

CREATE INDEX IF NOT EXISTS "RemoteComputerRoute_pathId_idx" ON "RemoteComputerRoute"("pathId");
CREATE INDEX IF NOT EXISTS "RemoteComputerRoute_computerId_idx" ON "RemoteComputerRoute"("computerId");

ALTER TABLE "RemoteComputerRoute" DROP CONSTRAINT IF EXISTS "RemoteComputerRoute_userId_fkey";
ALTER TABLE "RemoteComputerRoute" ADD CONSTRAINT "RemoteComputerRoute_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RemoteComputerRoute" DROP CONSTRAINT IF EXISTS "RemoteComputerRoute_computerId_fkey";
ALTER TABLE "RemoteComputerRoute" ADD CONSTRAINT "RemoteComputerRoute_computerId_fkey" FOREIGN KEY ("computerId") REFERENCES "RemoteComputer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RemoteComputerRoute" DROP CONSTRAINT IF EXISTS "RemoteComputerRoute_pathId_fkey";
ALTER TABLE "RemoteComputerRoute" ADD CONSTRAINT "RemoteComputerRoute_pathId_fkey" FOREIGN KEY ("pathId") REFERENCES "RemoteNetworkPath"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "RemoteDesktopSession" ADD COLUMN IF NOT EXISTS "reason" TEXT;
ALTER TABLE "RemoteDesktopSession" ADD COLUMN IF NOT EXISTS "pathId" UUID;
ALTER TABLE "RemoteDesktopSession" ADD COLUMN IF NOT EXISTS "pathName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "RemoteDesktopSession" ADD COLUMN IF NOT EXISTS "lastSeenAt" TIMESTAMP(3);
