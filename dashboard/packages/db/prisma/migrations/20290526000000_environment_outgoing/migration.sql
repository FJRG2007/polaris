-- The addresses an environment that limits its outgoing connections may reach.
ALTER TABLE "Environment" ADD COLUMN IF NOT EXISTS "outgoingHosts" TEXT NOT NULL DEFAULT '[]';
