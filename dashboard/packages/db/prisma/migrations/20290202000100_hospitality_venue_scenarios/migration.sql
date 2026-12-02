-- Hospitality venue scenarios: archived venues, delivery-only brands, staff at several
-- venues, how each room serves (a dining room or a bar), a room
-- closed by hand or open only for its season (a summer terrace), a whole room booked
-- for a private event, offers limited to some areas (happy hour at the bar only), and
-- the record of rooms moved between venues (a room that becomes its own restaurant,
-- or two venues merged), which Undo reads.
--
-- Only adds, and every default is what each venue does today: a room serves as its
-- venue does, is open all year, a booking holds its table only, an offer runs in the
-- whole venue. To reverse: drop the new table and the added columns; nothing older
-- reads them.

ALTER TABLE "HospitalityRoom" ADD COLUMN IF NOT EXISTS "service" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityRoom" ADD COLUMN IF NOT EXISTS "closed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "HospitalityRoom" ADD COLUMN IF NOT EXISTS "seasonFrom" TEXT;
ALTER TABLE "HospitalityRoom" ADD COLUMN IF NOT EXISTS "seasonTo" TEXT;

ALTER TABLE "HospitalityReservation" ADD COLUMN IF NOT EXISTS "roomId" UUID;

ALTER TABLE "HospitalityPromotion" ADD COLUMN IF NOT EXISTS "areaIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

CREATE TABLE IF NOT EXISTS "HospitalityVenueMove" (
    "id" UUID NOT NULL,
    "fromVenueId" UUID NOT NULL,
    "toVenueId" UUID NOT NULL,
    "createdVenue" BOOLEAN NOT NULL DEFAULT false,
    "plan" JSONB NOT NULL,
    "byName" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    "undoneByName" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "HospitalityVenueMove_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityVenueMove_fromVenueId_at_idx" ON "HospitalityVenueMove"("fromVenueId", "at");
CREATE INDEX IF NOT EXISTS "HospitalityVenueMove_toVenueId_at_idx" ON "HospitalityVenueMove"("toVenueId", "at");

-- A venue archived (one a merge left empty): out of the pickers and new sales, history kept.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);

-- A delivery-only brand: an area with no rooms that a takeaway or delivery check carries.
ALTER TABLE "HospitalityArea" ADD COLUMN IF NOT EXISTS "brand" BOOLEAN NOT NULL DEFAULT false;

-- One person at several venues: the venues besides their own. Empty: only their own, as today.
ALTER TABLE "HospitalityStaff" ADD COLUMN IF NOT EXISTS "alsoVenueIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
CREATE INDEX IF NOT EXISTS "HospitalityStaff_alsoVenueIds_idx" ON "HospitalityStaff" USING GIN ("alsoVenueIds");
