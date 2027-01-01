-- The task a run of a Polar agent was given. Tasks stays the only store of the
-- work itself; this only says which run is about which task.
ALTER TABLE "PolarAgentRun" ADD COLUMN IF NOT EXISTS "taskId" UUID;
CREATE INDEX IF NOT EXISTS "PolarAgentRun_taskId_idx" ON "PolarAgentRun"("taskId");
