-- The position a camera returns to when privacy goes off.
ALTER TABLE "Camera" ADD COLUMN IF NOT EXISTS "publicPreset" TEXT;
