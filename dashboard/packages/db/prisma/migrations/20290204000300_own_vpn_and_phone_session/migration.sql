-- Polaris's own VPN is not a move away from the account's network, and the
-- phone app can prove a session with its own key. Additive: nullable columns
-- only, so every existing row reads as before. Written to be rerunnable.

-- AlterTable
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "mobileKeyId" UUID;
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "vpnExitIp" TEXT;

-- AlterTable
ALTER TABLE "VpnPeer" ADD COLUMN IF NOT EXISTS "connectedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "VpnProxyUsage" ADD COLUMN IF NOT EXISTS "loginAt" TIMESTAMP(3);
