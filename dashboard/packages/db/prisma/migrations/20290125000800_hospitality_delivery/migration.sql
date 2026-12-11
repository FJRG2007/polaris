-- Delivery orders next to the numbered takeaways: a channel on the order, the driver
-- on a payment collected at the door, the venue's delivery terms (0 = off) and one
-- table of deliveries. Everything added has a default that leaves every existing row
-- reading as it did. A product whose selling hours name the takeaway channel is sold
-- for delivery too, as it was before delivery existed; one that names no channel is
-- sold everywhere already. Safe to run twice: the backfill skips a product that
-- already lists delivery.
-- Reverse:
--   UPDATE "HospitalityProduct" SET "schedule" = jsonb_set("schedule", '{channels}', ("schedule"->'channels') - 'delivery')
--     WHERE jsonb_typeof("schedule"->'channels') = 'array' AND ("schedule"->'channels') @> '["delivery"]'::jsonb;
--   ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "channel";
--   ALTER TABLE "HospitalityPayment" DROP COLUMN IF EXISTS "driverId";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "deliveryFee";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "deliveryFreeOver";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "deliveryMinimum";
--   DROP TABLE IF EXISTS "HospitalityDelivery";
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "channel" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityPayment" ADD COLUMN IF NOT EXISTS "driverId" UUID;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "deliveryFee" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "deliveryFreeOver" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "deliveryMinimum" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "HospitalityDelivery" (
    "orderId" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "phoneKey" TEXT NOT NULL DEFAULT '',
    "street" TEXT NOT NULL DEFAULT '',
    "number" TEXT NOT NULL DEFAULT '',
    "floor" TEXT NOT NULL DEFAULT '',
    "postcode" TEXT NOT NULL DEFAULT '',
    "city" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "wantedAt" TIMESTAMP(3),
    "payment" TEXT NOT NULL DEFAULT 'cash',
    "changeFor" INTEGER NOT NULL DEFAULT 0,
    "fee" INTEGER NOT NULL DEFAULT 0,
    "freeOver" INTEGER NOT NULL DEFAULT 0,
    "minimum" INTEGER NOT NULL DEFAULT 0,
    "feeTaxBp" INTEGER NOT NULL DEFAULT 0,
    "feeLineId" UUID,
    "driverId" UUID,
    "driverName" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'received',
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "kitchenAt" TIMESTAMP(3),
    "readyAt" TIMESTAMP(3),
    "outAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "canceledAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityDelivery_pkey" PRIMARY KEY ("orderId")
);

CREATE INDEX IF NOT EXISTS "HospitalityDelivery_venueId_status_receivedAt_idx" ON "HospitalityDelivery"("venueId", "status", "receivedAt");
CREATE INDEX IF NOT EXISTS "HospitalityDelivery_venueId_phoneKey_idx" ON "HospitalityDelivery"("venueId", "phoneKey");

UPDATE "HospitalityProduct"
SET "schedule" = jsonb_set("schedule", '{channels}', ("schedule"->'channels') || '["delivery"]'::jsonb)
WHERE jsonb_typeof("schedule"->'channels') = 'array'
  AND ("schedule"->'channels') @> '["takeaway"]'::jsonb
  AND NOT (("schedule"->'channels') @> '["delivery"]'::jsonb);
