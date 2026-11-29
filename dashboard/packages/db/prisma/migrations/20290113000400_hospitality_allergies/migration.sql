-- What the guests of a check said they cannot eat (allergen keys): the check,
-- the kitchen screen and the station's paper show it. Additive: every existing
-- check has none. Reversible: DROP COLUMN "allergies".
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "allergies" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
