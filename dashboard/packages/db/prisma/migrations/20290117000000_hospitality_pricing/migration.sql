-- Area prices, promotions, surcharges and product availability. Additive only:
-- new columns with defaults that price every existing check exactly as before
-- (no promotion, no surcharge, no service charge, always available), and one
-- new table. Safe to run twice.
-- Reverse: DROP TABLE IF EXISTS "HospitalityPromotion";
--          ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "promoOff", DROP COLUMN IF EXISTS "promoName", DROP COLUMN IF EXISTS "surcharge";
--          ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "serviceBp", DROP COLUMN IF EXISTS "promoCode", DROP COLUMN IF EXISTS "promoIds";
--          ALTER TABLE "HospitalityArea" DROP COLUMN IF EXISTS "surchargeKind", DROP COLUMN IF EXISTS "surchargeValue", DROP COLUMN IF EXISTS "minimumSpend";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "serviceBp", DROP COLUMN IF EXISTS "promoStacking", DROP COLUMN IF EXISTS "timeZone";
--          ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "schedule";
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "promoOff" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "promoName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "surcharge" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "serviceBp" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "promoCode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "promoIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "HospitalityArea" ADD COLUMN IF NOT EXISTS "surchargeKind" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "HospitalityArea" ADD COLUMN IF NOT EXISTS "surchargeValue" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityArea" ADD COLUMN IF NOT EXISTS "minimumSpend" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "serviceBp" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "promoStacking" TEXT NOT NULL DEFAULT 'best';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "timeZone" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "schedule" JSONB;

CREATE TABLE IF NOT EXISTS "HospitalityPromotion" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "buy" INTEGER NOT NULL DEFAULT 0,
    "pay" INTEGER NOT NULL DEFAULT 0,
    "productIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "categoryIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "slots" JSONB,
    "days" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "fromMinute" INTEGER,
    "toMinute" INTEGER,
    "startsOn" TEXT,
    "endsOn" TEXT,
    "channels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "code" TEXT,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "roles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "position" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityPromotion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityPromotion_venueId_active_idx" ON "HospitalityPromotion"("venueId", "active");
