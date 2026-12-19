-- Lights that carry a label can be kept in sync: one changes and the rest
-- follow. Additive: every existing label stays a plain name.
ALTER TABLE "PlaceLabel" ADD COLUMN IF NOT EXISTS "keepInSync" BOOLEAN NOT NULL DEFAULT false;
