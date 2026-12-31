-- A service that runs from an image may deploy again by itself when its tag moves.
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "updateImage" BOOLEAN NOT NULL DEFAULT false;
