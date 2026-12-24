-- The organization shelf a Polar project, custom agent, skill and connected
-- repository belong to. Additive: nullable columns and their indexes. Every
-- existing row stays null, which is the personal shelf, so nothing already set
-- up moves or disappears.
ALTER TABLE "PolarProject" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "PolarProject_orgId_idx" ON "PolarProject"("orgId");
ALTER TABLE "PolarAgent" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "PolarAgent_orgId_idx" ON "PolarAgent"("orgId");
ALTER TABLE "PolarSkill" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "PolarSkill_orgId_idx" ON "PolarSkill"("orgId");
ALTER TABLE "AgentRepo" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "AgentRepo_orgId_idx" ON "AgentRepo"("orgId");
