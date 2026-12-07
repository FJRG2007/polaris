-- Per-device limits set by the venue admin (null: no limit), and the device
-- that opened each order so its open tables can be counted. Additive only.
ALTER TABLE "HospitalityDevice" ADD COLUMN "maxOpenTables" INTEGER,
ADD COLUMN "maxDiscountBp" INTEGER;

ALTER TABLE "HospitalityOrder" ADD COLUMN "deviceId" UUID;

CREATE INDEX "HospitalityOrder_venueId_deviceId_status_idx" ON "HospitalityOrder"("venueId", "deviceId", "status");
