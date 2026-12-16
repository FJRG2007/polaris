-- What a device was called by its maker last time it was read, so a rename made
-- at the source can follow into the name shown while a name set in Places stays.
-- Additive and rerunnable; null reads as not recorded yet.
ALTER TABLE "PlaceDevice" ADD COLUMN IF NOT EXISTS "sourceName" TEXT;
