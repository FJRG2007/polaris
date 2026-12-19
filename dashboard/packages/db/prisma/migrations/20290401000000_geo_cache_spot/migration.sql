-- Where on the map a cached IP location was, when the answer said. Additive and safe to run twice.

ALTER TABLE "GeoIpCache" ADD COLUMN IF NOT EXISTS "latitude" DOUBLE PRECISION;
ALTER TABLE "GeoIpCache" ADD COLUMN IF NOT EXISTS "longitude" DOUBLE PRECISION;
