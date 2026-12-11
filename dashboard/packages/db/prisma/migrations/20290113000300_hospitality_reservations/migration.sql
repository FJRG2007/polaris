-- Bookings and the waitlist of a venue's host stand. A booking has a time and
-- maybe a table; a party on the waitlist has the wait it was quoted. The screen
-- makes the id, so a retried save never writes two.
-- Additive. Reversible: DROP TABLE "HospitalityReservation".
CREATE TABLE IF NOT EXISTS "HospitalityReservation" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'booking',
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "partySize" INTEGER NOT NULL DEFAULT 2,
    "at" TIMESTAMP(3),
    "tableId" UUID,
    "quotedMinutes" INTEGER,
    "note" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'booked',
    "orderId" UUID,
    "seatedAt" TIMESTAMP(3),
    "byName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityReservation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityReservation_venueId_status_at_idx" ON "HospitalityReservation"("venueId", "status", "at");
CREATE INDEX IF NOT EXISTS "HospitalityReservation_venueId_createdAt_idx" ON "HospitalityReservation"("venueId", "createdAt");

DO $$ BEGIN
    ALTER TABLE "HospitalityReservation" ADD CONSTRAINT "HospitalityReservation_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "HospitalityVenue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
