-- What scheduled tasks and runs of several tasks do with their work once done.
-- Additive and safe to run again.
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "finish" TEXT;
ALTER TABLE "AgentOrchestrationRun" ADD COLUMN IF NOT EXISTS "finish" TEXT;
