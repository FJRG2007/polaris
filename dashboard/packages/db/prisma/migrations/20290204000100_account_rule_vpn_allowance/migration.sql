-- An account access rule may stand aside for a VPN exit. Additive: one column
-- with a default, so every existing rule reads "off" and behaves as before.
-- Written to be rerunnable.

-- AlterTable
ALTER TABLE "AccountAccessRule" ADD COLUMN IF NOT EXISTS "vpnAllowance" TEXT NOT NULL DEFAULT 'off';
