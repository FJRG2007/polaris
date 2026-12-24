-- Session limits and the new-device rule (@polaris/core session-limits).
-- Every column is nullable with no default, and null means "nothing set" or
-- "nothing owed", so existing organizations, accounts and sessions keep exactly
-- the behavior they had. Additive and rerunnable.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "sessionLimits" JSONB;
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "sessionLimits" JSONB;
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "limitHeldAt" TIMESTAMP(3);
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "displacedAt" TIMESTAMP(3);
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "newDeviceRule" TEXT;
