-- Copies of a service on another server, kept by that server.
ALTER TABLE "Deployment" ADD COLUMN IF NOT EXISTS "serverCopies" TEXT;
