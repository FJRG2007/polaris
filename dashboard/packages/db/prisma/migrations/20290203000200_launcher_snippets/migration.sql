-- Snippets Comet inserts, kept by an account or shared with an
-- organization. Additive: a new table, nothing existing changes. Written to
-- be rerunnable.

-- CreateTable
CREATE TABLE IF NOT EXISTS "LauncherSnippet" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "orgId" UUID,
    "name" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "keyword" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LauncherSnippet_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LauncherSnippet_userId_orgId_idx" ON "LauncherSnippet"("userId", "orgId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LauncherSnippet_orgId_idx" ON "LauncherSnippet"("orgId");

-- AddForeignKey
ALTER TABLE "LauncherSnippet" DROP CONSTRAINT IF EXISTS "LauncherSnippet_userId_fkey";
ALTER TABLE "LauncherSnippet" ADD CONSTRAINT "LauncherSnippet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LauncherSnippet" DROP CONSTRAINT IF EXISTS "LauncherSnippet_orgId_fkey";
ALTER TABLE "LauncherSnippet" ADD CONSTRAINT "LauncherSnippet_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
