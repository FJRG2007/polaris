-- Hospitality service model: preparation stations per venue mapped to rooms, the
-- venue's service steps, and every existing venue given the stations it already
-- routes to, so an install that updates sends each line exactly where it did.
--
-- Only adds. To reverse: drop the two venue columns, the station index and the
-- two station columns; the station rows made here are the ones whose key is
-- 'kitchen', 'bar' or a route name, and nothing else reads them.

-- Service steps: on, as every venue works today.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "prepStep" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "passStep" BOOLEAN NOT NULL DEFAULT true;

-- A station's stable name, and the rooms it serves (empty: all of them).
ALTER TABLE "HospitalityStation" ADD COLUMN IF NOT EXISTS "key" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityStation" ADD COLUMN IF NOT EXISTS "roomIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

-- Rows made before keys existed (nothing wrote them) take their id, so the index below holds.
UPDATE "HospitalityStation" SET "key" = "id"::text WHERE "key" = '';
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityStation_venueId_key_key" ON "HospitalityStation"("venueId", "key");

-- Every venue gets the kitchen and the bar it has always routed to, serving every room.
INSERT INTO "HospitalityStation" ("id", "venueId", "key", "name", "kind", "position")
SELECT gen_random_uuid(), v."id", 'kitchen', '', 'kitchen', 0 FROM "HospitalityVenue" v
ON CONFLICT ("venueId", "key") DO NOTHING;
INSERT INTO "HospitalityStation" ("id", "venueId", "key", "name", "kind", "position")
SELECT gen_random_uuid(), v."id", 'bar', '', 'bar', 1 FROM "HospitalityVenue" v
ON CONFLICT ("venueId", "key") DO NOTHING;

-- And a station for every other name a category or a product routes to ("pizza"),
-- named as it was typed, so those lines keep going to the same screen and printer.
INSERT INTO "HospitalityStation" ("id", "venueId", "key", "name", "kind", "position")
SELECT gen_random_uuid(), v."id", r."station", r."station", 'other', 2
FROM "HospitalityVenue" v
CROSS JOIN (
    SELECT "station" FROM "HospitalityCategory"
    UNION
    SELECT "station" FROM "HospitalityProduct" WHERE "station" IS NOT NULL
) r
WHERE r."station" NOT IN ('', 'kitchen', 'bar', 'direct')
ON CONFLICT ("venueId", "key") DO NOTHING;
