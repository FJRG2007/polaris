-- The organization shelf an agent session, a scheduled task and an
-- organization-wide environment belong to. Additive: nullable columns and their
-- indexes. Every existing row stays null, which is the personal shelf, so
-- nothing already set up moves or disappears.
ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "AgentSession_orgId_idx" ON "AgentSession"("orgId");
ALTER TABLE "AgentSessionSchedule" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "AgentSessionSchedule_orgId_idx" ON "AgentSessionSchedule"("orgId");
ALTER TABLE "AgentEnvironment" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "AgentEnvironment_orgId_idx" ON "AgentEnvironment"("orgId");
