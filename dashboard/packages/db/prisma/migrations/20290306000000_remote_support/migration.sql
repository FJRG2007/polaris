-- Remote support (docs/remote-support-plan.md, phase 1): the sessions, their
-- one-time codes and the computers enrolled for unattended help. Additive
-- only, and every statement is safe to run twice.
-- CreateTable
CREATE TABLE IF NOT EXISTS "SupportSession" (
    "id" UUID NOT NULL,
    "helperId" UUID,
    "hostUserId" UUID,
    "deviceId" UUID,
    "orgId" UUID,
    "kind" TEXT NOT NULL DEFAULT 'attended',
    "mode" TEXT NOT NULL DEFAULT 'view',
    "permissions" JSONB NOT NULL DEFAULT '{}',
    "carrier" TEXT NOT NULL DEFAULT 'relay',
    "hostName" TEXT NOT NULL DEFAULT '',
    "outcome" TEXT NOT NULL DEFAULT 'waiting',
    "reason" TEXT,
    "bytesIn" BIGINT NOT NULL DEFAULT 0,
    "bytesOut" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hostJoinedAt" TIMESTAMP(3),
    "viewerJoinedAt" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3),
    "lastSeenAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "SupportSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SupportCode" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "rendezvousHash" TEXT NOT NULL,
    "issuerRole" TEXT NOT NULL,
    "issuerId" UUID NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "SupportDevice" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "orgId" UUID,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT '',
    "signingKey" BYTEA NOT NULL,
    "kemKey" BYTEA NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "policy" TEXT NOT NULL DEFAULT 'ask',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportSession_helperId_createdAt_idx" ON "SupportSession"("helperId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportSession_helperId_endedAt_idx" ON "SupportSession"("helperId", "endedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportSession_hostUserId_createdAt_idx" ON "SupportSession"("hostUserId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportSession_orgId_createdAt_idx" ON "SupportSession"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportSession_createdAt_idx" ON "SupportSession"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SupportCode_sessionId_key" ON "SupportCode"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SupportCode_rendezvousHash_key" ON "SupportCode"("rendezvousHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportCode_expiresAt_idx" ON "SupportCode"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "SupportDevice_fingerprint_key" ON "SupportDevice"("fingerprint");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportDevice_userId_idx" ON "SupportDevice"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SupportDevice_orgId_idx" ON "SupportDevice"("orgId");

-- AddForeignKey
ALTER TABLE "SupportSession" DROP CONSTRAINT IF EXISTS "SupportSession_deviceId_fkey";
ALTER TABLE "SupportSession" ADD CONSTRAINT "SupportSession_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "SupportDevice"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportCode" DROP CONSTRAINT IF EXISTS "SupportCode_sessionId_fkey";
ALTER TABLE "SupportCode" ADD CONSTRAINT "SupportCode_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "SupportSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
