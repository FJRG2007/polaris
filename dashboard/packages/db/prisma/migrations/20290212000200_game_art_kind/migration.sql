-- Whether a Steam app is a game or software (an Application or a Tool in its
-- PICS info), kept with its picture so presence says "Using" for Wallpaper
-- Engine without asking Steam on every read. Additive; reversed by dropping
-- the column.
ALTER TABLE "GameArt" ADD COLUMN IF NOT EXISTS "kind" TEXT;
