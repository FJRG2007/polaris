-- The servers a service runs on besides its own.
ALTER TABLE "Application" ADD COLUMN IF NOT EXISTS "spread" TEXT;

CREATE TABLE IF NOT EXISTS "ServiceServer" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "actorId" UUID,
    "targetId" UUID NOT NULL,
    "deploymentId" UUID,
    "replicas" INTEGER,
    "imageTag" TEXT,
    "proven" TEXT NOT NULL DEFAULT '[]',
    "misses" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "detail" TEXT,
    "failedAt" TIMESTAMP(3),
    "leavingAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServiceServer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ServiceServer_applicationId_targetId_key" ON "ServiceServer"("applicationId", "targetId");
CREATE INDEX IF NOT EXISTS "ServiceServer_targetId_idx" ON "ServiceServer"("targetId");

ALTER TABLE "ServiceServer" DROP CONSTRAINT IF EXISTS "ServiceServer_applicationId_fkey";
ALTER TABLE "ServiceServer" ADD CONSTRAINT "ServiceServer_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ServiceServer" DROP CONSTRAINT IF EXISTS "ServiceServer_targetId_fkey";
ALTER TABLE "ServiceServer" ADD CONSTRAINT "ServiceServer_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "DeployTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE;
