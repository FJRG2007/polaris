-- Unattended access to a computer (docs/remote-support-plan.md, P8). Additive:
-- the device keys become optional, since a computer is now approved by a token
-- and proves itself with its access key.
ALTER TABLE "SupportDevice" ALTER COLUMN "signingKey" DROP NOT NULL;
ALTER TABLE "SupportDevice" ALTER COLUMN "kemKey" DROP NOT NULL;
ALTER TABLE "SupportDevice" ALTER COLUMN "fingerprint" DROP NOT NULL;
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "tokenHash" TEXT;
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "allowedUserIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "timeZone" TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "days" INTEGER NOT NULL DEFAULT 127;
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "fromMinute" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "toMinute" INTEGER NOT NULL DEFAULT 1440;
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "maxSessionMinutes" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "SupportDevice" ADD COLUMN IF NOT EXISTS "locked" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS "SupportDevice_tokenHash_key" ON "SupportDevice"("tokenHash");

ALTER TABLE "SupportSession" ADD COLUMN IF NOT EXISTS "endsAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "SupportSession_deviceId_createdAt_idx" ON "SupportSession"("deviceId", "createdAt");

CREATE TABLE IF NOT EXISTS "SupportPairing" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT '',
    "deviceId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SupportPairing_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SupportPairing_codeHash_key" ON "SupportPairing"("codeHash");
CREATE UNIQUE INDEX IF NOT EXISTS "SupportPairing_tokenHash_key" ON "SupportPairing"("tokenHash");
CREATE INDEX IF NOT EXISTS "SupportPairing_expiresAt_idx" ON "SupportPairing"("expiresAt");
