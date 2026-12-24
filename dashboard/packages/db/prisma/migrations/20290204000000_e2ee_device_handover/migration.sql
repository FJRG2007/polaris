-- New devices of an account reach its end-to-end keys from its other devices
-- (docs/chat-e2ee-mls.md, "New devices of an account"). Additive: two new
-- tables and one nullable column; nothing existing changes, and every account
-- without a row in "E2eeDeviceTrust" is on the default ("convenient").
-- Rerunnable.
--
-- Reverse:
--   DROP TABLE IF EXISTS "E2eeDeviceKeyRequest";
--   DROP TABLE IF EXISTS "E2eeDeviceTrust";
--   DROP INDEX IF EXISTS "MlsDevice_sessionId_idx";
--   ALTER TABLE "MlsDevice" DROP COLUMN IF EXISTS "sessionId";

-- AlterTable
ALTER TABLE "MlsDevice" ADD COLUMN IF NOT EXISTS "sessionId" UUID;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MlsDevice_sessionId_idx" ON "MlsDevice"("sessionId");

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeDeviceTrust" (
    "userId" UUID NOT NULL,
    "mode" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "akVersion" INTEGER NOT NULL,
    "signature" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "E2eeDeviceTrust_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "E2eeDeviceKeyRequest" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "newDeviceId" TEXT NOT NULL,
    "publicKey" BYTEA NOT NULL,
    "origin" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "approverDeviceId" TEXT,
    "akVersion" INTEGER,
    "envelope" BYTEA,
    "signature" BYTEA,
    "answeredAt" TIMESTAMP(3),
    "deniedAt" TIMESTAMP(3),

    CONSTRAINT "E2eeDeviceKeyRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "E2eeDeviceKeyRequest_userId_newDeviceId_key" ON "E2eeDeviceKeyRequest"("userId", "newDeviceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeDeviceKeyRequest_userId_expiresAt_idx" ON "E2eeDeviceKeyRequest"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "E2eeDeviceKeyRequest_sessionId_idx" ON "E2eeDeviceKeyRequest"("sessionId");

-- AddForeignKey
ALTER TABLE "E2eeDeviceTrust" DROP CONSTRAINT IF EXISTS "E2eeDeviceTrust_userId_fkey";
ALTER TABLE "E2eeDeviceTrust" ADD CONSTRAINT "E2eeDeviceTrust_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "E2eeDeviceKeyRequest" DROP CONSTRAINT IF EXISTS "E2eeDeviceKeyRequest_userId_fkey";
ALTER TABLE "E2eeDeviceKeyRequest" ADD CONSTRAINT "E2eeDeviceKeyRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
