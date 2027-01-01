-- Repositories whose pipelines may deploy a project without a stored key, and the
-- short-lived keys each one was given.
CREATE TABLE IF NOT EXISTS "DeployCiRule" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "base" TEXT NOT NULL,
    "repository" TEXT NOT NULL,
    "repositoryId" TEXT,
    "branch" TEXT NOT NULL DEFAULT '',
    "environment" TEXT NOT NULL DEFAULT '',
    "lastUsedAt" TIMESTAMP(3),
    "lastRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DeployCiRule_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DeployCiRule_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DeployCiRule_userId_fkey" FOREIGN KEY ("userId")
        REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "DeployCiRule_projectId_base_repository_branch_environment_key"
    ON "DeployCiRule"("projectId", "base", "repository", "branch", "environment");
CREATE INDEX IF NOT EXISTS "DeployCiRule_userId_idx" ON "DeployCiRule"("userId");

ALTER TABLE "ApiKey" ADD COLUMN IF NOT EXISTS "ciRuleId" UUID;
CREATE INDEX IF NOT EXISTS "ApiKey_ciRuleId_expiresAt_idx" ON "ApiKey"("ciRuleId", "expiresAt");
DO $$ BEGIN
    ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_ciRuleId_fkey" FOREIGN KEY ("ciRuleId")
        REFERENCES "DeployCiRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
