-- The faster, dearer tier a session was switched to. Off unless asked for.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "fast" BOOLEAN NOT NULL DEFAULT false;
