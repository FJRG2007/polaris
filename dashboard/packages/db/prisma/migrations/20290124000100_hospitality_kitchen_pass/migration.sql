-- The kitchen pass and the takeaway call on the guest's phone. Additive only:
-- one nullable column and two new tables, nothing existing changes. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "servedAt";
--   DROP TABLE IF EXISTS "HospitalityStationMessage";
--   DROP TABLE IF EXISTS "HospitalityPickupPush";
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "servedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "HospitalityStationMessage" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "toStation" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "fromName" TEXT NOT NULL DEFAULT '',
    "fromStation" TEXT NOT NULL DEFAULT 'floor',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ackAt" TIMESTAMP(3),
    "ackByName" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "HospitalityStationMessage_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalityStationMessage_venueId_createdAt_idx" ON "HospitalityStationMessage"("venueId", "createdAt");

CREATE TABLE IF NOT EXISTS "HospitalityPickupPush" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityPickupPush_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityPickupPush_orderId_endpoint_key" ON "HospitalityPickupPush"("orderId", "endpoint");
CREATE INDEX IF NOT EXISTS "HospitalityPickupPush_createdAt_idx" ON "HospitalityPickupPush"("createdAt");
