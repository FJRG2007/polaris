-- The "/" commands a session's agent last said it runs.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "agentCommands" JSONB;
