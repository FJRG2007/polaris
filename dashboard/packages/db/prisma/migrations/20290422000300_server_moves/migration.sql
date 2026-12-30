-- A service being moved to another server without going down.
CREATE TABLE IF NOT EXISTS "ServerMove" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "openKey" UUID,
    "ownerId" UUID NOT NULL,
    "actorId" UUID,
    "fromTargetId" UUID NOT NULL,
    "toTargetId" UUID NOT NULL,
    "fromLabel" TEXT NOT NULL,
    "toLabel" TEXT NOT NULL,
    "fromDeploymentId" UUID,
    "deploymentId" UUID,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "running" BOOLEAN NOT NULL DEFAULT true,
    "copied" TEXT NOT NULL DEFAULT '{}',
    "totalBytes" BIGINT,
    "copiedBytes" BIGINT,
    "stopped" TEXT,
    "stoppedAt" TIMESTAMP(3),
    "switchedAt" TIMESTAMP(3),
    "names" TEXT,
    "error" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "ServerMove_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ServerMove_openKey_key" ON "ServerMove"("openKey");
CREATE INDEX IF NOT EXISTS "ServerMove_applicationId_createdAt_idx" ON "ServerMove"("applicationId", "createdAt");
CREATE INDEX IF NOT EXISTS "ServerMove_state_leaseUntil_idx" ON "ServerMove"("state", "leaseUntil");
