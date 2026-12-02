-- Code environments (`lib/agents/environments`): a session container's network
-- policy, variables, sealed secrets and setup script, kept per person or for
-- the whole organization, plus each person's default and the environment a
-- session runs in.
--
-- Additive and rerunnable: new tables and a nullable column, created only when
-- missing. A session without an environment runs exactly as before.
CREATE TABLE IF NOT EXISTS "AgentEnvironment" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "scope" TEXT NOT NULL DEFAULT 'personal',
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "networkAccess" TEXT NOT NULL DEFAULT 'limited',
    "allowedHosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowPackageManagers" BOOLEAN NOT NULL DEFAULT true,
    "allowMcpServers" BOOLEAN NOT NULL DEFAULT true,
    "variables" JSONB NOT NULL DEFAULT '{}',
    "secretNames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "encryptedSecrets" BYTEA,
    "secretsNonce" BYTEA,
    "secretsKeyId" TEXT,
    "setupScript" TEXT NOT NULL DEFAULT '',
    "repositories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentEnvironment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AgentEnvironment_ownerId_name_idx" ON "AgentEnvironment"("ownerId", "name");
CREATE INDEX IF NOT EXISTS "AgentEnvironment_scope_name_idx" ON "AgentEnvironment"("scope", "name");
CREATE INDEX IF NOT EXISTS "AgentEnvironment_repositories_idx" ON "AgentEnvironment" USING GIN ("repositories");

-- One name per person, and one per organization, whatever the case: a name is
-- how an environment is picked by an API call. Partial, since Postgres counts
-- two null owners as distinct.
CREATE UNIQUE INDEX IF NOT EXISTS "AgentEnvironment_owner_name_key" ON "AgentEnvironment"("ownerId", lower("name")) WHERE "ownerId" IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "AgentEnvironment_organization_name_key" ON "AgentEnvironment"(lower("name")) WHERE "scope" = 'organization';

ALTER TABLE "AgentEnvironment" DROP CONSTRAINT IF EXISTS "AgentEnvironment_ownerId_fkey";
ALTER TABLE "AgentEnvironment" ADD CONSTRAINT "AgentEnvironment_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "AgentEnvironmentDefault" (
    "userId" UUID NOT NULL,
    "environmentId" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentEnvironmentDefault_pkey" PRIMARY KEY ("userId")
);

CREATE INDEX IF NOT EXISTS "AgentEnvironmentDefault_environmentId_idx" ON "AgentEnvironmentDefault"("environmentId");

ALTER TABLE "AgentEnvironmentDefault" DROP CONSTRAINT IF EXISTS "AgentEnvironmentDefault_userId_fkey";
ALTER TABLE "AgentEnvironmentDefault" ADD CONSTRAINT "AgentEnvironmentDefault_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentEnvironmentDefault" DROP CONSTRAINT IF EXISTS "AgentEnvironmentDefault_environmentId_fkey";
ALTER TABLE "AgentEnvironmentDefault" ADD CONSTRAINT "AgentEnvironmentDefault_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "AgentEnvironment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentSession" ADD COLUMN IF NOT EXISTS "environmentId" UUID;
CREATE INDEX IF NOT EXISTS "AgentSession_environmentId_state_idx" ON "AgentSession"("environmentId", "state");
ALTER TABLE "AgentSession" DROP CONSTRAINT IF EXISTS "AgentSession_environmentId_fkey";
ALTER TABLE "AgentSession" ADD CONSTRAINT "AgentSession_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "AgentEnvironment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
