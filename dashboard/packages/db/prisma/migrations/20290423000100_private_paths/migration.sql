-- An encrypted connection that lets services on one server call a service on another
-- by its private name.
CREATE TABLE IF NOT EXISTS "PrivatePath" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "serviceKind" TEXT NOT NULL,
    "serviceId" UUID NOT NULL,
    "fromTargetId" UUID NOT NULL,
    "atTargetId" UUID NOT NULL,
    "listenTargetId" UUID NOT NULL,
    "listenPort" INTEGER NOT NULL,
    "atPublicKey" TEXT NOT NULL,
    "atKeySealed" TEXT NOT NULL,
    "fromPublicKey" TEXT NOT NULL,
    "fromKeySealed" TEXT NOT NULL,
    "ports" TEXT NOT NULL DEFAULT '[]',
    "answering" BOOLEAN NOT NULL DEFAULT false,
    "fronting" BOOLEAN NOT NULL DEFAULT false,
    "applied" TEXT,
    "state" TEXT NOT NULL DEFAULT 'starting',
    "error" TEXT,
    "checkedAt" TIMESTAMP(3),
    "unusedSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PrivatePath_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PrivatePath_fromTargetId_fkey" FOREIGN KEY ("fromTargetId") REFERENCES "DeployTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PrivatePath_atTargetId_fkey" FOREIGN KEY ("atTargetId") REFERENCES "DeployTarget"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "PrivatePath_serviceId_fromTargetId_atTargetId_key" ON "PrivatePath"("serviceId", "fromTargetId", "atTargetId");
CREATE UNIQUE INDEX IF NOT EXISTS "PrivatePath_listenTargetId_listenPort_key" ON "PrivatePath"("listenTargetId", "listenPort");
CREATE INDEX IF NOT EXISTS "PrivatePath_fromTargetId_idx" ON "PrivatePath"("fromTargetId");
CREATE INDEX IF NOT EXISTS "PrivatePath_atTargetId_idx" ON "PrivatePath"("atTargetId");

-- How visitors of a service that is moving are held while its last files are copied.
ALTER TABLE "ServerMove" ADD COLUMN IF NOT EXISTS "front" TEXT;
