-- What each customer-facing screen of a venue shows: the check being paid at
-- the till it faces and the amount asked for now, or nothing. One row per
-- screen number; the till overwrites it as the amount changes.
-- Additive. Reversible: DROP TABLE "HospitalityDisplay".
CREATE TABLE IF NOT EXISTS "HospitalityDisplay" (
    "venueId" UUID NOT NULL,
    "screen" INTEGER NOT NULL,
    "orderId" UUID,
    "amount" INTEGER,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityDisplay_pkey" PRIMARY KEY ("venueId", "screen")
);

DO $$ BEGIN
    ALTER TABLE "HospitalityDisplay" ADD CONSTRAINT "HospitalityDisplay_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "HospitalityVenue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
