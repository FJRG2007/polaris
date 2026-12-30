-- Component groups, manual status, link, tags, hidden components and the
-- history window of a status page. Additive only.
ALTER TABLE "StatusPage" ADD COLUMN IF NOT EXISTS "historyDays" INTEGER NOT NULL DEFAULT 90;

CREATE TABLE IF NOT EXISTS "StatusComponentGroup" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "collapse" TEXT NOT NULL DEFAULT 'expanded',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusComponentGroup_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "StatusComponentGroup_pageId_position_idx" ON "StatusComponentGroup"("pageId", "position");

ALTER TABLE "StatusComponent" ADD COLUMN IF NOT EXISTS "groupId" UUID;
ALTER TABLE "StatusComponent" ADD COLUMN IF NOT EXISTS "statusOverride" TEXT;
ALTER TABLE "StatusComponent" ADD COLUMN IF NOT EXISTS "link" TEXT NOT NULL DEFAULT '';
ALTER TABLE "StatusComponent" ADD COLUMN IF NOT EXISTS "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "StatusComponent" ADD COLUMN IF NOT EXISTS "hidden" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "StatusComponent_groupId_idx" ON "StatusComponent"("groupId");

ALTER TABLE "StatusComponentGroup" DROP CONSTRAINT IF EXISTS "StatusComponentGroup_pageId_fkey";
ALTER TABLE "StatusComponentGroup" ADD CONSTRAINT "StatusComponentGroup_pageId_fkey"
    FOREIGN KEY ("pageId") REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "StatusComponent" DROP CONSTRAINT IF EXISTS "StatusComponent_groupId_fkey";
ALTER TABLE "StatusComponent" ADD CONSTRAINT "StatusComponent_groupId_fkey"
    FOREIGN KEY ("groupId") REFERENCES "StatusComponentGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
