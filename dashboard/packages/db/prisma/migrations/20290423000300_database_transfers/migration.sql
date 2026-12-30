-- Moving what one database holds into another, followed from Databases.
CREATE TABLE IF NOT EXISTS "DatabaseTransfer" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL DEFAULT '',
    "engine" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "step" TEXT NOT NULL DEFAULT 'reading',
    "doneBytes" BIGINT NOT NULL DEFAULT 0,
    "totalBytes" BIGINT,
    "error" TEXT,
    "backupId" UUID,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "DatabaseTransfer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "DatabaseTransfer_ownerId_startedAt_idx" ON "DatabaseTransfer"("ownerId", "startedAt");
CREATE INDEX IF NOT EXISTS "DatabaseTransfer_targetKey_status_idx" ON "DatabaseTransfer"("targetKey", "status");

ALTER TABLE "DatabaseTransfer" DROP CONSTRAINT IF EXISTS "DatabaseTransfer_ownerId_fkey";
ALTER TABLE "DatabaseTransfer" ADD CONSTRAINT "DatabaseTransfer_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
