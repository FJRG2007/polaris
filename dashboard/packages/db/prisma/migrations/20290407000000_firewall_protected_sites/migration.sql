-- Protected sites: hostnames not hosted on Polaris that the firewall fronts. Additive and safe to run twice.
CREATE TABLE IF NOT EXISTS "ProtectedSite" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "originUrl" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'dns',
    "tlsMode" TEXT NOT NULL DEFAULT 'full',
    "minTls" TEXT NOT NULL DEFAULT '1.2',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "edgeConfig" TEXT,
    "dnsOkAt" TIMESTAMP(3),
    "dnsDetail" TEXT,
    "certOkAt" TIMESTAMP(3),
    "certDetail" TEXT,
    "originOkAt" TIMESTAMP(3),
    "originDetail" TEXT,
    "liveAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProtectedSite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ProtectedSite_hostname_key" ON "ProtectedSite"("hostname");
CREATE INDEX IF NOT EXISTS "ProtectedSite_ownerId_hostname_idx" ON "ProtectedSite"("ownerId", "hostname");
DO $$ BEGIN
    ALTER TABLE "ProtectedSite" ADD CONSTRAINT "ProtectedSite_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
