-- The customer screen beside a till is a per-venue choice: whether one is used
-- at all, and what it shows (the charge while paying, the thank-you with the
-- change, the receipt QR, the venue's name while idle). Additive: one nullable
-- column. Existing venues keep NULL, which reads as on with everything shown,
-- what every venue had before this.
-- AlterTable
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "customerScreen" JSONB;
