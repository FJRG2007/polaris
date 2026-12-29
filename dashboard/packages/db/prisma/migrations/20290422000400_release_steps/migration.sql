-- What a release runs before it starts, and how long the one it replaces keeps answering.
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "preDeployCommand" TEXT;
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "drainSeconds" INTEGER;
