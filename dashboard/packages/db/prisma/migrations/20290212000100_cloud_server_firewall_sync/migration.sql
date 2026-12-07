-- The provider firewall in front of a server Polaris created: what the host
-- firewall allows, what was last applied at the provider, and how the last
-- attempt went. Additive; reversed by dropping the five columns.
ALTER TABLE "CloudServer" ADD COLUMN IF NOT EXISTS "firewallWanted" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "CloudServer" ADD COLUMN IF NOT EXISTS "firewallPorts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "CloudServer" ADD COLUMN IF NOT EXISTS "firewallSyncedAt" TIMESTAMP(3);
ALTER TABLE "CloudServer" ADD COLUMN IF NOT EXISTS "firewallError" TEXT;
ALTER TABLE "CloudServer" ADD COLUMN IF NOT EXISTS "firewallAttemptAt" TIMESTAMP(3);
