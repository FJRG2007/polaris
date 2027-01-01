-- The models a person starred in the model picker.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "favoriteModels" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
