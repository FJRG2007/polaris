-- CreateTable
CREATE TABLE IF NOT EXISTS "GitlabReviewRepo" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "projectId" INTEGER NOT NULL,
    "fullName" TEXT NOT NULL,
    "isPrivate" BOOLEAN NOT NULL DEFAULT true,
    "pullRequests" BOOLEAN,
    "hookId" INTEGER,
    "hookTokenHash" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitlabReviewRepo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "GitlabReviewRun" (
    "id" UUID NOT NULL,
    "repoId" UUID NOT NULL,
    "mrIid" INTEGER NOT NULL,
    "headSha" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'running',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GitlabReviewRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "GitlabReviewRepo_ownerId_projectId_key" ON "GitlabReviewRepo"("ownerId", "projectId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "GitlabReviewRepo_projectId_idx" ON "GitlabReviewRepo"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "GitlabReviewRun_repoId_mrIid_headSha_key" ON "GitlabReviewRun"("repoId", "mrIid", "headSha");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "GitlabReviewRun_repoId_mrIid_idx" ON "GitlabReviewRun"("repoId", "mrIid");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "GitlabReviewRepo" ADD CONSTRAINT "GitlabReviewRepo_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "GitlabReviewRun" ADD CONSTRAINT "GitlabReviewRun_repoId_fkey" FOREIGN KEY ("repoId") REFERENCES "GitlabReviewRepo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
