-- How long a Code session's machine may run: when it came up, when its person
-- was told it is about to end, and an environment's own limit. Additive.
ALTER TABLE "AgentMachine" ADD COLUMN IF NOT EXISTS "runFrom" TIMESTAMP(3);
ALTER TABLE "AgentMachine" ADD COLUMN IF NOT EXISTS "limitWarnedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "AgentMachine_runFrom_idx" ON "AgentMachine"("runFrom");
ALTER TABLE "AgentEnvironmentMachine" ADD COLUMN IF NOT EXISTS "mostHours" INTEGER;
