-- Remote desktops: the computers the optional app opens, and who opened which
-- one when. Only adds. To reverse: drop the two tables.

CREATE TABLE IF NOT EXISTS "RemoteComputer" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "host" TEXT NOT NULL DEFAULT '',
    "port" INTEGER NOT NULL DEFAULT 0,
    "domain" TEXT NOT NULL DEFAULT '',
    "username" TEXT NOT NULL DEFAULT '',
    "encryptedSecret" BYTEA,
    "secretNonce" BYTEA,
    "secretKeyId" TEXT,
    "serverId" UUID,
    "description" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastUsedAt" TIMESTAMP(3),

    CONSTRAINT "RemoteComputer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RemoteComputer_name_idx" ON "RemoteComputer"("name");

CREATE TABLE IF NOT EXISTS "RemoteDesktopSession" (
    "id" UUID NOT NULL,
    "computerId" UUID,
    "computerName" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "protocol" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "connectedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "outcome" TEXT NOT NULL DEFAULT 'requested',
    "bytesIn" BIGINT NOT NULL DEFAULT 0,
    "bytesOut" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "RemoteDesktopSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RemoteDesktopSession_computerId_requestedAt_idx" ON "RemoteDesktopSession"("computerId", "requestedAt");
CREATE INDEX IF NOT EXISTS "RemoteDesktopSession_userId_requestedAt_idx" ON "RemoteDesktopSession"("userId", "requestedAt");
CREATE INDEX IF NOT EXISTS "RemoteDesktopSession_requestedAt_idx" ON "RemoteDesktopSession"("requestedAt");

ALTER TABLE "RemoteDesktopSession" DROP CONSTRAINT IF EXISTS "RemoteDesktopSession_computerId_fkey";
ALTER TABLE "RemoteDesktopSession" ADD CONSTRAINT "RemoteDesktopSession_computerId_fkey" FOREIGN KEY ("computerId") REFERENCES "RemoteComputer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
