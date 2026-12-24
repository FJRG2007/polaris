-- The organization shelf a place belongs to. Additive: a nullable column and
-- its index. Every existing place stays null, which is the personal shelf, so
-- nothing already set up moves or disappears.
ALTER TABLE "Place" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "Place_orgId_idx" ON "Place"("orgId");
