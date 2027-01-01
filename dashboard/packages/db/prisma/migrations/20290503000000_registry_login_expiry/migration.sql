-- When a container registry login stops working, and that its owner was told.
ALTER TABLE "RegistryCredential" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);
ALTER TABLE "RegistryCredential" ADD COLUMN IF NOT EXISTS "expiryWarnedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "RegistryCredential_lastTestedAt_idx" ON "RegistryCredential"("lastTestedAt");
CREATE INDEX IF NOT EXISTS "RegistryCredential_expiresAt_idx" ON "RegistryCredential"("expiresAt");
