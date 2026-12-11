-- What an end-to-end chat device said it was when it registered, so the
-- account's device list can name it ("Brave on Windows") after the session it
-- came with has ended. Additive: nullable columns only, so every existing row
-- reads as before. Written to be rerunnable.
--
-- Reversal:
--   ALTER TABLE "MlsDevice" DROP COLUMN IF EXISTS "userAgent";
--   ALTER TABLE "MlsDevice" DROP COLUMN IF EXISTS "userAgentBrands";
--   ALTER TABLE "MlsDevice" DROP COLUMN IF EXISTS "userAgentPlatform";

-- AlterTable
ALTER TABLE "MlsDevice" ADD COLUMN IF NOT EXISTS "userAgent" TEXT;
ALTER TABLE "MlsDevice" ADD COLUMN IF NOT EXISTS "userAgentBrands" TEXT;
ALTER TABLE "MlsDevice" ADD COLUMN IF NOT EXISTS "userAgentPlatform" TEXT;
