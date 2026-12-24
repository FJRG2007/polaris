-- Bookings from the guest's phone: a per-venue switch, the booking page's link
-- and the largest party it takes; and where each reservation came from.
-- Additive only: new defaulted or nullable columns and one unique index;
-- nothing existing changes. Safe to run twice.
-- Reverse:
--   DROP INDEX IF EXISTS "HospitalityVenue_bookingSlug_key";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "bookingEnabled";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "bookingSlug";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "bookingMaxParty";
--   ALTER TABLE "HospitalityReservation" DROP COLUMN IF EXISTS "source";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "bookingEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "bookingSlug" TEXT;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "bookingMaxParty" INTEGER NOT NULL DEFAULT 8;
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityVenue_bookingSlug_key" ON "HospitalityVenue"("bookingSlug");

ALTER TABLE "HospitalityReservation" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'staff';
