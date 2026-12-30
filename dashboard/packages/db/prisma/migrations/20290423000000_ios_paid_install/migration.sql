-- The Apple Developer account that signs the iPhone app, and the members' devices.
CREATE TABLE IF NOT EXISTS "AppleDeveloperAccount" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "keyId" TEXT NOT NULL,
    "issuerId" TEXT NOT NULL,
    "apiKeyCiphertext" BYTEA NOT NULL,
    "apiKeyNonce" BYTEA NOT NULL,
    "apiKeyKeyId" TEXT NOT NULL,
    "certResourceId" TEXT,
    "certPem" TEXT,
    "certExpiresAt" TIMESTAMP(3),
    "certKeyCiphertext" BYTEA,
    "certKeyNonce" BYTEA,
    "certKeyKeyId" TEXT,
    "bundleResourceId" TEXT,
    "bundleIdentifier" TEXT,
    "profileResourceId" TEXT,
    "profileContent" TEXT,
    "profileFingerprint" TEXT,
    "profileExpiresAt" TIMESTAMP(3),
    "teamId" TEXT,
    "teamName" TEXT,
    "iphoneCount" INTEGER NOT NULL DEFAULT 0,
    "ipadCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppleDeveloperAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "AppleDevice" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "udid" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "osVersion" TEXT NOT NULL,
    "appleId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "inProfile" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppleDevice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AppleDevice_udid_key" ON "AppleDevice"("udid");
CREATE INDEX IF NOT EXISTS "AppleDevice_userId_idx" ON "AppleDevice"("userId");

ALTER TABLE "AppleDevice" DROP CONSTRAINT IF EXISTS "AppleDevice_userId_fkey";
ALTER TABLE "AppleDevice" ADD CONSTRAINT "AppleDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
