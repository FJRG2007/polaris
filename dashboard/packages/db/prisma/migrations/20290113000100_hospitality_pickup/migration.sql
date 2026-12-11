-- Takeaway and counter orders: the number the customer is called by, when the
-- order was called (ready to collect) and when it was collected. Additive: every
-- existing order has no number. Reversible: DROP COLUMN "pickupNo", "readyAt",
-- "collectedAt" and DROP INDEX "HospitalityOrder_venueId_pickupNo_idx".
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "pickupNo" INTEGER;
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "readyAt" TIMESTAMP(3);
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "collectedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "HospitalityOrder_venueId_pickupNo_idx" ON "HospitalityOrder"("venueId", "pickupNo");
