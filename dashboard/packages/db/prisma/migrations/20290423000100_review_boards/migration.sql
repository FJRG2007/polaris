-- Review boards: new tables only, nothing existing changes.
CREATE TABLE IF NOT EXISTS "ReviewBoard" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "parentId" UUID,
    "position" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'review',
    "repository" TEXT,
    "prNumber" INTEGER,
    "branch" TEXT,
    "baseRef" TEXT,
    "headSha" TEXT,
    "sessionId" UUID,
    "blocks" JSONB NOT NULL DEFAULT '[]',
    "lenses" JSONB NOT NULL DEFAULT '[]',
    "decisions" JSONB NOT NULL DEFAULT '[]',
    "nextId" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewBoard_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReviewBoardFile" (
    "id" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "previousPath" TEXT,
    "status" TEXT NOT NULL,
    "additions" INTEGER NOT NULL DEFAULT 0,
    "deletions" INTEGER NOT NULL DEFAULT 0,
    "base" TEXT,
    "head" TEXT,
    "summaries" JSONB,

    CONSTRAINT "ReviewBoardFile_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReviewBoardEvent" (
    "id" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "actorId" UUID,
    "byAgent" BOOLEAN NOT NULL DEFAULT false,
    "action" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReviewBoardEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ReviewBoardView" (
    "boardId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "viewed" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewBoardView_pkey" PRIMARY KEY ("boardId", "userId")
);

CREATE TABLE IF NOT EXISTS "ReviewBoardPreference" (
    "userId" UUID NOT NULL,
    "diff" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReviewBoardPreference_pkey" PRIMARY KEY ("userId")
);

CREATE INDEX IF NOT EXISTS "ReviewBoard_ownerId_parentId_updatedAt_idx" ON "ReviewBoard"("ownerId", "parentId", "updatedAt");
CREATE INDEX IF NOT EXISTS "ReviewBoard_parentId_position_idx" ON "ReviewBoard"("parentId", "position");
CREATE INDEX IF NOT EXISTS "ReviewBoard_sessionId_idx" ON "ReviewBoard"("sessionId");
CREATE INDEX IF NOT EXISTS "ReviewBoardEvent_boardId_createdAt_idx" ON "ReviewBoardEvent"("boardId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewBoardFile_boardId_path_key" ON "ReviewBoardFile"("boardId", "path");

ALTER TABLE "ReviewBoard" DROP CONSTRAINT IF EXISTS "ReviewBoard_ownerId_fkey";
ALTER TABLE "ReviewBoard" ADD CONSTRAINT "ReviewBoard_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewBoard" DROP CONSTRAINT IF EXISTS "ReviewBoard_parentId_fkey";
ALTER TABLE "ReviewBoard" ADD CONSTRAINT "ReviewBoard_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ReviewBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewBoardFile" DROP CONSTRAINT IF EXISTS "ReviewBoardFile_boardId_fkey";
ALTER TABLE "ReviewBoardFile" ADD CONSTRAINT "ReviewBoardFile_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "ReviewBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewBoardEvent" DROP CONSTRAINT IF EXISTS "ReviewBoardEvent_boardId_fkey";
ALTER TABLE "ReviewBoardEvent" ADD CONSTRAINT "ReviewBoardEvent_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "ReviewBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewBoardView" DROP CONSTRAINT IF EXISTS "ReviewBoardView_boardId_fkey";
ALTER TABLE "ReviewBoardView" ADD CONSTRAINT "ReviewBoardView_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "ReviewBoard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewBoardView" DROP CONSTRAINT IF EXISTS "ReviewBoardView_userId_fkey";
ALTER TABLE "ReviewBoardView" ADD CONSTRAINT "ReviewBoardView_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ReviewBoardPreference" DROP CONSTRAINT IF EXISTS "ReviewBoardPreference_userId_fkey";
ALTER TABLE "ReviewBoardPreference" ADD CONSTRAINT "ReviewBoardPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A board deleted by cascade (its owner gone) leaves no grant behind. Matches
-- no rows when this runs; kept so the orphan-cleanup guard sees every subject
-- kind covered. Both sides compare as text, whatever type each id column has.
DELETE FROM "AccessGrant" g
 WHERE g."subjectType" = 'polar.board'
   AND NOT EXISTS (SELECT 1 FROM "ReviewBoard" b WHERE b."id"::text = g."subjectId"::text);
DELETE FROM "GrantUse" g
 WHERE g."subjectType" = 'polar.board'
   AND NOT EXISTS (SELECT 1 FROM "ReviewBoard" b WHERE b."id"::text = g."subjectId"::text);
