-- Port sharing: a port of a computer or a server published on a public address
-- through one of the owner's servers (`polaris share`). Additive only; to reverse,
-- drop the "PortShare" table.
CREATE TABLE IF NOT EXISTS "PortShare" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "hostname" TEXT,
    "publicPort" INTEGER,
    "publicTargetId" UUID NOT NULL,
    "listenPort" INTEGER NOT NULL,
    "localPort" INTEGER NOT NULL,
    "origin" TEXT NOT NULL,
    "originLabel" TEXT NOT NULL,
    "originTargetId" UUID,
    "access" TEXT NOT NULL DEFAULT 'public',
    "passwordHash" TEXT,
    "orgId" UUID,
    "temporary" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publicKey" TEXT NOT NULL,
    "privateKeySealed" TEXT NOT NULL,
    "peerPublicKey" TEXT NOT NULL,
    "peerPrivateKeySealed" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortShare_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PortShare_publicTargetId_listenPort_key" ON "PortShare"("publicTargetId", "listenPort");
CREATE UNIQUE INDEX IF NOT EXISTS "PortShare_publicTargetId_publicPort_key" ON "PortShare"("publicTargetId", "publicPort");
CREATE UNIQUE INDEX IF NOT EXISTS "PortShare_hostname_key" ON "PortShare"("hostname");
CREATE UNIQUE INDEX IF NOT EXISTS "PortShare_name_key" ON "PortShare"("name");
CREATE INDEX IF NOT EXISTS "PortShare_ownerId_createdAt_idx" ON "PortShare"("ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "PortShare_expiresAt_idx" ON "PortShare"("expiresAt");
CREATE INDEX IF NOT EXISTS "PortShare_temporary_lastSeenAt_idx" ON "PortShare"("temporary", "lastSeenAt");

ALTER TABLE "PortShare" DROP CONSTRAINT IF EXISTS "PortShare_publicTargetId_fkey";
ALTER TABLE "PortShare" ADD CONSTRAINT "PortShare_publicTargetId_fkey" FOREIGN KEY ("publicTargetId") REFERENCES "DeployTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortShare" DROP CONSTRAINT IF EXISTS "PortShare_originTargetId_fkey";
ALTER TABLE "PortShare" ADD CONSTRAINT "PortShare_originTargetId_fkey" FOREIGN KEY ("originTargetId") REFERENCES "DeployTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;
