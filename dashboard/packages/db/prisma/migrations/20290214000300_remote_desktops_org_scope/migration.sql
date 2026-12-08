-- Remote desktops follow the open shelf: a computer belongs to the
-- organization it was added in, and its sessions keep that organization so a
-- shelf's activity log stays its own. Additive: two nullable columns and their
-- indexes. Existing rows keep NULL, which is the personal shelf, so every
-- computer added before this stays where its people already find it.
-- AlterTable
ALTER TABLE "RemoteComputer" ADD COLUMN IF NOT EXISTS "orgId" UUID;

-- AlterTable
ALTER TABLE "RemoteDesktopSession" ADD COLUMN IF NOT EXISTS "orgId" UUID;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RemoteComputer_orgId_name_idx" ON "RemoteComputer"("orgId", "name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RemoteDesktopSession_orgId_requestedAt_idx" ON "RemoteDesktopSession"("orgId", "requestedAt");
