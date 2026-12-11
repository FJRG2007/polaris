-- Where an imported soundboard sound came from, and the title it had there.
-- Additive only; every statement is a no-op the second time.

-- AlterTable
ALTER TABLE "ChatSpaceSound" ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT;
ALTER TABLE "ChatSpaceSound" ADD COLUMN IF NOT EXISTS "sourceTitle" TEXT;
