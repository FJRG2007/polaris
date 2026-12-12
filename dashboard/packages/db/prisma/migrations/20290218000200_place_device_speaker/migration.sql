-- Soundbars and speakers in Places: how loud one is, whether it is muted, its
-- input and sound mode, and what it can be set to, as one document on the
-- device row, read and written whole like a switch's settings.
--
-- Nullable and empty to start: the next read fills it in. Running it a second
-- time is a no-op.

-- AlterTable
ALTER TABLE "PlaceDevice" ADD COLUMN IF NOT EXISTS "speaker" JSONB;
