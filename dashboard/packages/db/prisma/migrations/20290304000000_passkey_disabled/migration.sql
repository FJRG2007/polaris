-- A passkey can be turned off without being removed.
--
-- Null is on, which is every passkey that exists when this runs: nothing is
-- backfilled and nothing changes for anybody until they turn one off. While it
-- is set the credential neither signs in nor confirms a step-up; it stays on the
-- account so the same key can prove itself again to be turned back on.

ALTER TABLE "Passkey" ADD COLUMN IF NOT EXISTS "disabledAt" TIMESTAMP(3);
