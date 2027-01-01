-- Sets of services somebody saved to create again. Safe to run twice.
CREATE TABLE IF NOT EXISTS "DeployTemplate" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "orgId" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "source" BYTEA NOT NULL,
    "sourceNonce" BYTEA NOT NULL,
    "sourceKeyId" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeployTemplate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "DeployTemplate_ownerId_name_idx" ON "DeployTemplate"("ownerId", "name");
CREATE INDEX IF NOT EXISTS "DeployTemplate_orgId_name_idx" ON "DeployTemplate"("orgId", "name");
