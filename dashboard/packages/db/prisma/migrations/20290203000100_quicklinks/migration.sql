-- Quicklinks the launcher opens, kept by an account or shared with an
-- organization. Additive: a new table, nothing existing changes. Written to
-- be rerunnable.

-- CreateTable
CREATE TABLE IF NOT EXISTS "Quicklink" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "orgId" UUID,
    "name" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "icon" TEXT,
    "openWith" TEXT NOT NULL DEFAULT 'default',
    "alias" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Quicklink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Quicklink_userId_orgId_idx" ON "Quicklink"("userId", "orgId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "Quicklink_orgId_idx" ON "Quicklink"("orgId");

-- AddForeignKey
ALTER TABLE "Quicklink" DROP CONSTRAINT IF EXISTS "Quicklink_userId_fkey";
ALTER TABLE "Quicklink" ADD CONSTRAINT "Quicklink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Quicklink" DROP CONSTRAINT IF EXISTS "Quicklink_orgId_fkey";
ALTER TABLE "Quicklink" ADD CONSTRAINT "Quicklink_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
