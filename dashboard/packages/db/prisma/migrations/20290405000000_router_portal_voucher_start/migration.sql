-- Access codes that start at a future time, and codes made from another source. Additive and safe to run twice.
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMP(3);
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "sourceRef" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "RouterPortalVoucher_routerId_networkId_sourceRef_key" ON "RouterPortalVoucher"("routerId", "networkId", "sourceRef");
