-- Pull requests paused from the Code review page, and the commit a run was started for.
ALTER TABLE "AgentRepo" ADD COLUMN IF NOT EXISTS "skippedPrs" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "AgentRun" ADD COLUMN IF NOT EXISTS "headSha" TEXT;
