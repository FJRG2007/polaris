-- Polar Code computers pair themselves: the desktop app's key for this Polaris
-- and whether its owner turned it off. Additive and safe to run twice.
ALTER TABLE "AgentRunner" ADD COLUMN IF NOT EXISTS "deviceKey" TEXT;
ALTER TABLE "AgentRunner" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "AgentRunner_userId_deviceKey_key" ON "AgentRunner"("userId", "deviceKey");
