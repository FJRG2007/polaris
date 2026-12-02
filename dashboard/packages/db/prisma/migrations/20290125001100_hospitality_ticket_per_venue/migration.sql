-- A ticket number is unique within its venue, not across the install. Every venue
-- numbers its own series from 1 (the counter is per venue and year) and every venue
-- starts with the prefix "T", so with one index over the whole table the second
-- venue's first paid check collided with the first venue's and could not be paid.
-- Safe to run twice.
-- Reverse:
--   DROP INDEX IF EXISTS "HospitalityOrder_venueId_ticketNo_key";
--   CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityOrder_ticketNo_key" ON "HospitalityOrder"("ticketNo");
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityOrder_venueId_ticketNo_key" ON "HospitalityOrder"("venueId", "ticketNo");

DROP INDEX IF EXISTS "HospitalityOrder_ticketNo_key";
