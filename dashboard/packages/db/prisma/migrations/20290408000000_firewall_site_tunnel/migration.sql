-- Protected sites in tunnel mode: the port share the connector dials and when it was first seen. Additive and safe to run twice.
ALTER TABLE "ProtectedSite" ADD COLUMN IF NOT EXISTS "shareId" UUID;
ALTER TABLE "ProtectedSite" ADD COLUMN IF NOT EXISTS "connectorOkAt" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "ProtectedSite_shareId_key" ON "ProtectedSite"("shareId");
DO $$ BEGIN
    ALTER TABLE "ProtectedSite" ADD CONSTRAINT "ProtectedSite_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "PortShare"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
