-- Whether a service may be restarted to keep its server from going down.
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "overloadPriority" TEXT NOT NULL DEFAULT 'normal';
