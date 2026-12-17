-- Notes: a page icon, an optional cover, and a trash (dashboard/apps/web/src/lib/notes/note-service.ts).
-- Additive and rerunnable: nullable columns, null meaning none and not trashed.
ALTER TABLE "Note" ADD COLUMN IF NOT EXISTS "icon" TEXT;
ALTER TABLE "Note" ADD COLUMN IF NOT EXISTS "cover" TEXT;
ALTER TABLE "Note" ADD COLUMN IF NOT EXISTS "trashedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Note_userId_trashedAt_idx" ON "Note"("userId", "trashedAt");
CREATE INDEX IF NOT EXISTS "Note_spaceId_trashedAt_idx" ON "Note"("spaceId", "trashedAt");
