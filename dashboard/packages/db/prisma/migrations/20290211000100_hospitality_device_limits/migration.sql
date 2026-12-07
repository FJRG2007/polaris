-- Per-device limits set by the venue admin (null: no limit), and the device
-- that opened each order so its open tables can be counted. Additive only,
-- and rerunnable: a run that stopped part way is finished by running it again.
ALTER TABLE "HospitalityDevice" ADD COLUMN IF NOT EXISTS "maxOpenTables" INTEGER,
ADD COLUMN IF NOT EXISTS "maxDiscountBp" INTEGER;

ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "deviceId" UUID;

CREATE INDEX IF NOT EXISTS "HospitalityOrder_venueId_deviceId_status_idx" ON "HospitalityOrder"("venueId", "deviceId", "status");
