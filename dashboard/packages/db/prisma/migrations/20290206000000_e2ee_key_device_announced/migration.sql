-- One new device of an account, one notice (BUG-0313): when the account was
-- told that a session's browser holds its end-to-end key, kept per session and
-- per request, so a later request from the same session is not announced again
-- and "It's mine" holds on every browser of the account. Additive: two nullable
-- columns; existing rows read as "not told", exactly as before. Rerunnable.
--
-- Reverse:
--   ALTER TABLE "E2eeDeviceKeyRequest" DROP COLUMN IF EXISTS "announcedAt";
--   ALTER TABLE "SessionState" DROP COLUMN IF EXISTS "keyDeviceAnnouncedAt";

-- AlterTable
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "keyDeviceAnnouncedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "E2eeDeviceKeyRequest" ADD COLUMN IF NOT EXISTS "announcedAt" TIMESTAMP(3);
