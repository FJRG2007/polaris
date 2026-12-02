-- Hospitality preparation modes: a venue (and, if it chooses, one station) can
-- print the order at the station and track nothing more, besides tracking it on
-- the kitchen screen or having no kitchen at all.
--
-- Only adds. Every venue maps to exactly what it does today: prepStep on is
-- 'screen' (the default), prepStep off is 'none'. prepStep stays and is still
-- written, so a reader that only knows the switch keeps working. To reverse:
-- drop the two "prepMode" columns.

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "prepMode" TEXT NOT NULL DEFAULT 'screen';
UPDATE "HospitalityVenue" SET "prepMode" = 'none' WHERE "prepStep" = false AND "prepMode" = 'screen';

-- Empty: the station follows its venue.
ALTER TABLE "HospitalityStation" ADD COLUMN IF NOT EXISTS "prepMode" TEXT NOT NULL DEFAULT '';
