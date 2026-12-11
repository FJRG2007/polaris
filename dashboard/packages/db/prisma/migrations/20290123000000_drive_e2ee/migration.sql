-- Drive end-to-end encryption, keys and migration ledger: the account's Drive
-- key (public halves and envelopes the server cannot open), one row per
-- existing file on its way through the migration, and time-limited agent
-- grants approved from another of the owner's devices. Nothing reads these
-- until the release constant and the account's own switch are both on.
--
-- Additive only: three new tables. Safe to run twice.
-- Reverse: DROP TABLE IF EXISTS "DriveE2eeGrant", "DriveE2eeItem", "DriveE2eeAccount";
CREATE TABLE IF NOT EXISTS "DriveE2eeAccount" (
    "userId" UUID NOT NULL,
    "dkVersion" INTEGER NOT NULL,
    "akVersion" INTEGER NOT NULL,
    "signPublicKey" BYTEA NOT NULL,
    "hpkePublicKey" BYTEA NOT NULL,
    "envelope" BYTEA NOT NULL,
    "rootEnvelope" BYTEA NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'off',
    "padding" BOOLEAN NOT NULL DEFAULT true,
    "stateAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriveE2eeAccount_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "DriveE2eeAccount" DROP CONSTRAINT IF EXISTS "DriveE2eeAccount_userId_fkey";
ALTER TABLE "DriveE2eeAccount" ADD CONSTRAINT "DriveE2eeAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "DriveE2eeItem" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "pathHash" TEXT NOT NULL,
    "blobId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'plain',
    "sealedAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),
    "purgeAfter" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriveE2eeItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "DriveE2eeItem_userId_connectionId_pathHash_key" ON "DriveE2eeItem"("userId", "connectionId", "pathHash");
CREATE INDEX IF NOT EXISTS "DriveE2eeItem_userId_state_idx" ON "DriveE2eeItem"("userId", "state");
CREATE INDEX IF NOT EXISTS "DriveE2eeItem_state_purgeAfter_idx" ON "DriveE2eeItem"("state", "purgeAfter");
ALTER TABLE "DriveE2eeItem" DROP CONSTRAINT IF EXISTS "DriveE2eeItem_userId_fkey";
ALTER TABLE "DriveE2eeItem" ADD CONSTRAINT "DriveE2eeItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "DriveE2eeGrant" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "nodeId" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "requestedFrom" TEXT NOT NULL,
    "approvedFrom" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "publicKey" BYTEA NOT NULL,
    "privateKey" BYTEA,
    "privateNonce" BYTEA,
    "privateKeyId" TEXT,
    "sealedKey" BYTEA,
    "ttlSeconds" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriveE2eeGrant_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DriveE2eeGrant_userId_status_idx" ON "DriveE2eeGrant"("userId", "status");
CREATE INDEX IF NOT EXISTS "DriveE2eeGrant_status_expiresAt_idx" ON "DriveE2eeGrant"("status", "expiresAt");
ALTER TABLE "DriveE2eeGrant" DROP CONSTRAINT IF EXISTS "DriveE2eeGrant_userId_fkey";
ALTER TABLE "DriveE2eeGrant" ADD CONSTRAINT "DriveE2eeGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
