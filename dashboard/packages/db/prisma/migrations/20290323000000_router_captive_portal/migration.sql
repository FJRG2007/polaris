-- Captive portal of the Router app: vouchers staff issue and guests who register.
-- Additive and rerunnable. Nothing exists until a network turns the portal on.
CREATE TABLE IF NOT EXISTS "RouterPortalVoucher" (
    "id" UUID NOT NULL,
    "routerId" UUID NOT NULL,
    "networkId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "limitMinutes" INTEGER,
    "limitMegabytes" INTEGER,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "firstUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" UUID,

    CONSTRAINT "RouterPortalVoucher_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "RouterPortalVoucher_code_key" ON "RouterPortalVoucher"("code");
CREATE INDEX IF NOT EXISTS "RouterPortalVoucher_routerId_networkId_createdAt_idx" ON "RouterPortalVoucher"("routerId", "networkId", "createdAt");
CREATE INDEX IF NOT EXISTS "RouterPortalVoucher_expiresAt_idx" ON "RouterPortalVoucher"("expiresAt");

CREATE TABLE IF NOT EXISTS "RouterPortalGuest" (
    "id" UUID NOT NULL,
    "routerId" UUID NOT NULL,
    "networkId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactKind" TEXT NOT NULL,
    "contact" TEXT NOT NULL,
    "mac" TEXT NOT NULL DEFAULT '',
    "termsHash" TEXT NOT NULL DEFAULT '',
    "acceptedTermsAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouterPortalGuest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RouterPortalGuest_routerId_networkId_createdAt_idx" ON "RouterPortalGuest"("routerId", "networkId", "createdAt");
CREATE INDEX IF NOT EXISTS "RouterPortalGuest_createdAt_idx" ON "RouterPortalGuest"("createdAt");
CREATE INDEX IF NOT EXISTS "RouterPortalGuest_expiresAt_idx" ON "RouterPortalGuest"("expiresAt");
