-- A sign-in that still owes a factor is neither listed nor announced.
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "signInIncomplete" BOOLEAN NOT NULL DEFAULT false;

-- Which signed-in session answered a sign-in request from a browser.
ALTER TABLE "SignInApproval" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;

-- A guest device waiting for a signed-in account to let it on the network.
CREATE TABLE IF NOT EXISTS "PortalDeviceRequest" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "routerId" TEXT NOT NULL,
    "networkId" TEXT NOT NULL,
    "mac" TEXT NOT NULL,
    "dst" TEXT NOT NULL,
    "device" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "userId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalDeviceRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PortalDeviceRequest_codeHash_key" ON "PortalDeviceRequest"("codeHash");
CREATE INDEX IF NOT EXISTS "PortalDeviceRequest_routerId_networkId_mac_idx" ON "PortalDeviceRequest"("routerId", "networkId", "mac");
CREATE INDEX IF NOT EXISTS "PortalDeviceRequest_expiresAt_idx" ON "PortalDeviceRequest"("expiresAt");
