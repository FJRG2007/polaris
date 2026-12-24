-- A camera that detects now records on motion by default, and an event can be marked as a favorite. Additive and safe to run twice.
ALTER TABLE "Camera" ALTER COLUMN "recording" SET DEFAULT 'motion';
-- There is no record of whether "off" was chosen or merely the old column default,
-- so every enabled, non-battery camera that is detecting and records nothing moves to
-- "motion". Cameras with detection off, switched off, or on battery are left as they are.
UPDATE "Camera" SET "recording" = 'motion' WHERE "recording" = 'off' AND "detector" <> 'none' AND "enabled" = true AND "power" = 'mains';
ALTER TABLE "CameraEvent" ADD COLUMN IF NOT EXISTS "favorite" BOOLEAN NOT NULL DEFAULT false;
