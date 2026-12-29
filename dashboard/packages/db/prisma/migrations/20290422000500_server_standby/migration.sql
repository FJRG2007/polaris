-- The server a service starts on by itself when its own stops answering.
ALTER TABLE "ServerMove" ADD COLUMN IF NOT EXISTS "lost" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "ServerStandby" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "actorId" UUID,
    "targetId" UUID NOT NULL,
    "imageTag" TEXT,
    "checkedAt" TIMESTAMP(3),
    "missedSince" TIMESTAMP(3),
    "names" TEXT,
    "error" TEXT,
    "tookOverAt" TIMESTAMP(3),
    "tookOverFrom" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServerStandby_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ServerStandby_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ServerStandby_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "DeployTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "ServerStandby_applicationId_key" ON "ServerStandby"("applicationId");
CREATE INDEX IF NOT EXISTS "ServerStandby_targetId_idx" ON "ServerStandby"("targetId");
