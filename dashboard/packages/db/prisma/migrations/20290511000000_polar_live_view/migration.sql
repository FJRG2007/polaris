-- What a session's agent left running in the background, and how many lines its
-- checkout changed. Additive and safe to run again.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "liveState" JSONB;
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "linesAdded" INTEGER;
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "linesRemoved" INTEGER;
