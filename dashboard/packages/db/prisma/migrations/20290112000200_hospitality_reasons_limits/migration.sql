-- A venue's own lists of reasons to void and to comp, and how much each role may
-- discount before a manager signs it. Additive: an empty list shows the built-in
-- reasons, and no caps means every discount needs a manager, as before.
-- Reversible: DROP COLUMN "voidReasons", "compReasons", "discountLimits".
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "voidReasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "compReasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "discountLimits" JSONB;
