-- What each agent run was about and the stored key it ran on, for the list of runs. Additive and safe to run twice.
ALTER TABLE "AgentRun" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "AgentRun" ADD COLUMN IF NOT EXISTS "accountName" TEXT;
