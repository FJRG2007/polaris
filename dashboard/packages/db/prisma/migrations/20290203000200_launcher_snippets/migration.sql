-- Snippets Comet inserts, kept by an account or shared with an
-- organization. Additive: a new table, nothing existing changes.

-- CreateTable
CREATE TABLE "LauncherSnippet" (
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
CREATE INDEX "LauncherSnippet_userId_orgId_idx" ON "LauncherSnippet"("userId", "orgId");

-- CreateIndex
CREATE INDEX "LauncherSnippet_orgId_idx" ON "LauncherSnippet"("orgId");

-- AddForeignKey
ALTER TABLE "LauncherSnippet" ADD CONSTRAINT "LauncherSnippet_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LauncherSnippet" ADD CONSTRAINT "LauncherSnippet_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
