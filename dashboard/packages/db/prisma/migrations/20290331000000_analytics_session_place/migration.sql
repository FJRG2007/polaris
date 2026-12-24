-- Where a session was, below the country: filled after the visit by the shared IP
-- geolocation. Null until looked up, empty when the lookup had nothing to say.
-- Additive and safe to run twice.

ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "city" TEXT;
ALTER TABLE "AnalyticsSession" ADD COLUMN IF NOT EXISTS "region" TEXT;
