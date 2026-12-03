-- Menus and extras: buffet libre, prices by day, "make it a meal", shared option
-- groups, options sold out per venue, and buffet rounds on a check.
-- Additive only: new nullable or defaulted columns and one new table; nothing
-- existing changes. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "buffet";
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "dayPrices";
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "upsellId";
--   ALTER TABLE "HospitalityProduct" DROP COLUMN IF EXISTS "modifierSets";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "soldOutOptions";
--   ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "round";
--   DROP TABLE IF EXISTS "HospitalityModifierSet";
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "buffet" JSONB;
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "dayPrices" JSONB;
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "upsellId" UUID;
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "modifierSets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "soldOutOptions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "round" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "HospitalityModifierSet" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "groups" JSONB NOT NULL,
    "position" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HospitalityModifierSet_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityModifierSet_position_idx" ON "HospitalityModifierSet"("position");
