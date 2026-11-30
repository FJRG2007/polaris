-- Account key generations (VULN-0058): replaced account and Drive key
-- generations, each sealed under the one after it, and the one rotation an
-- account may have in progress. A column that marks a rotation as requested.
--
-- Additive only: three new tables and one nullable column. Safe to run twice.
-- Reverse: DROP TABLE IF EXISTS "DriveE2eeKeyGeneration", "ChatAccountKeyRotation", "ChatAccountKeyGeneration";
--          ALTER TABLE "ChatAccountKey" DROP COLUMN IF EXISTS "rotateRequestedAt";
ALTER TABLE "ChatAccountKey" ADD COLUMN IF NOT EXISTS "rotateRequestedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "ChatAccountKeyGeneration" (
    "userId" UUID NOT NULL,
    "akVersion" INTEGER NOT NULL,
    "signPublicKey" BYTEA NOT NULL,
    "hpkePublicKey" BYTEA NOT NULL,
    "sealedUnderNext" BYTEA NOT NULL,
    "handoverSignature" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatAccountKeyGeneration_pkey" PRIMARY KEY ("userId", "akVersion")
);
ALTER TABLE "ChatAccountKeyGeneration" DROP CONSTRAINT IF EXISTS "ChatAccountKeyGeneration_userId_fkey";
ALTER TABLE "ChatAccountKeyGeneration" ADD CONSTRAINT "ChatAccountKeyGeneration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "ChatAccountKeyRotation" (
    "userId" UUID NOT NULL,
    "fromVersion" INTEGER NOT NULL,
    "toVersion" INTEGER NOT NULL,
    "signPublicKey" BYTEA NOT NULL,
    "hpkePublicKey" BYTEA NOT NULL,
    "sealedUnderNext" BYTEA NOT NULL,
    "handoverSignature" BYTEA NOT NULL,
    "passwordEnvelope" BYTEA,
    "driveVersion" INTEGER,
    "driveSignPublicKey" BYTEA,
    "driveHpkePublicKey" BYTEA,
    "driveEnvelope" BYTEA,
    "driveRootEnvelope" BYTEA,
    "driveSealedUnderNext" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatAccountKeyRotation_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "ChatAccountKeyRotation" DROP CONSTRAINT IF EXISTS "ChatAccountKeyRotation_userId_fkey";
ALTER TABLE "ChatAccountKeyRotation" ADD CONSTRAINT "ChatAccountKeyRotation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "DriveE2eeKeyGeneration" (
    "userId" UUID NOT NULL,
    "dkVersion" INTEGER NOT NULL,
    "signPublicKey" BYTEA NOT NULL,
    "hpkePublicKey" BYTEA NOT NULL,
    "rootEnvelope" BYTEA NOT NULL,
    "sealedUnderNext" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DriveE2eeKeyGeneration_pkey" PRIMARY KEY ("userId", "dkVersion")
);
ALTER TABLE "DriveE2eeKeyGeneration" DROP CONSTRAINT IF EXISTS "DriveE2eeKeyGeneration_userId_fkey";
ALTER TABLE "DriveE2eeKeyGeneration" ADD CONSTRAINT "DriveE2eeKeyGeneration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
