-- Who is serving on a shared device right now (the venue's staffMode decides
-- whether anyone is asked). Additive: two nullable columns; dropping them
-- reverts it, and a device without them simply serves under its own name.
ALTER TABLE "HospitalityDevice" ADD COLUMN IF NOT EXISTS "staffId" UUID;
ALTER TABLE "HospitalityDevice" ADD COLUMN IF NOT EXISTS "staffSince" TIMESTAMP(3);
