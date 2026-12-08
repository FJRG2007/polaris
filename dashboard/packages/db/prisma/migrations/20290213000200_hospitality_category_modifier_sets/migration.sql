-- The shared option group sets a category lends every product in it, after
-- each product's own groups and its own sets. Empty - what every existing
-- category already uses - so nothing a till shows changes. Additive; reversed
-- by dropping the column.
ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "modifierSets" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
