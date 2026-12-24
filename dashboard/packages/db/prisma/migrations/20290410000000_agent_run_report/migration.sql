-- What a server run reports for its pull request's status comment.
ALTER TABLE "AgentRun" ADD COLUMN IF NOT EXISTS "report" TEXT;
