-- Pictures and videos made by Polar, and each person's default models. Additive.
CREATE TABLE IF NOT EXISTS "PolarMedia" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "rootId" UUID NOT NULL,
    "parentId" UUID,
    "head" BOOLEAN NOT NULL DEFAULT false,
    "inChat" BOOLEAN NOT NULL DEFAULT false,
    "threadId" UUID,
    "attachmentId" UUID,
    "kind" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "aspect" TEXT,
    "seconds" INTEGER,
    "progress" INTEGER,
    "failure" TEXT,
    "providerJobId" TEXT,
    "costUsd" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PolarMedia_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PolarMediaSetting" (
    "userId" UUID NOT NULL,
    "imageModel" TEXT,
    "editModel" TEXT,
    "videoModel" TEXT,
    CONSTRAINT "PolarMediaSetting_pkey" PRIMARY KEY ("userId")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarMedia_attachmentId_key" ON "PolarMedia"("attachmentId");
CREATE INDEX IF NOT EXISTS "PolarMedia_userId_head_id_idx" ON "PolarMedia"("userId", "head", "id");
CREATE INDEX IF NOT EXISTS "PolarMedia_userId_rootId_id_idx" ON "PolarMedia"("userId", "rootId", "id");
CREATE INDEX IF NOT EXISTS "PolarMedia_userId_kind_status_idx" ON "PolarMedia"("userId", "kind", "status");
CREATE INDEX IF NOT EXISTS "PolarMedia_status_updatedAt_idx" ON "PolarMedia"("status", "updatedAt");

ALTER TABLE "PolarMedia" DROP CONSTRAINT IF EXISTS "PolarMedia_userId_fkey";
ALTER TABLE "PolarMedia" ADD CONSTRAINT "PolarMedia_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarMedia" DROP CONSTRAINT IF EXISTS "PolarMedia_attachmentId_fkey";
ALTER TABLE "PolarMedia" ADD CONSTRAINT "PolarMedia_attachmentId_fkey" FOREIGN KEY ("attachmentId") REFERENCES "PolarAttachment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarMediaSetting" DROP CONSTRAINT IF EXISTS "PolarMediaSetting_userId_fkey";
ALTER TABLE "PolarMediaSetting" ADD CONSTRAINT "PolarMediaSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
