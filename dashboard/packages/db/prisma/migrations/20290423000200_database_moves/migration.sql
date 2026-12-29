-- A database moves to another server the way a service does.
ALTER TABLE "ServerMove" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'application';
ALTER TABLE "ServerMove" ADD COLUMN IF NOT EXISTS "follows" BOOLEAN NOT NULL DEFAULT false;
