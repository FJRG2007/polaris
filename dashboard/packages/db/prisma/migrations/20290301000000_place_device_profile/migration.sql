-- Appliances that describe themselves in Places: every property a maker's
-- capability profile lists for one, with what each last read, as one document
-- on the device row - read and written whole like a litter box's.
--
-- Nullable and empty to start: the next read fills it in. Written so that
-- running it a second time is a no-op.

-- AlterTable
ALTER TABLE "PlaceDevice" ADD COLUMN IF NOT EXISTS "profile" JSONB;
