-- The AI provider catalogue's lifecycle (apps/web/src/lib/integrations/provider-record.ts):
-- a provider can be deprecated or removed without its stored keys being lost,
-- a record can name the logo it is drawn by, and the signed provider feed keeps
-- the issue date of the copy it holds. Additive: every existing row reads as
-- active, which is what it was. Reversible by dropping these columns and indexes.
ALTER TABLE "ModelProviderEntry" ADD COLUMN IF NOT EXISTS "logo" TEXT;
ALTER TABLE "ModelProviderEntry" ADD COLUMN IF NOT EXISTS "replacedBy" TEXT;
ALTER TABLE "ModelProviderEntry" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "ModelProviderEntry" ADD COLUMN IF NOT EXISTS "statusReason" TEXT;
ALTER TABLE "ModelProviderEntry" ADD COLUMN IF NOT EXISTS "statusSince" TEXT;

ALTER TABLE "ModelProviderIndexState" ADD COLUMN IF NOT EXISTS "issued" TIMESTAMP(3);

-- The picker's keyset pages.
CREATE INDEX IF NOT EXISTS "ModelProviderEntry_status_rank_name_slug_idx" ON "ModelProviderEntry"("status", "rank", "name", "slug");

-- Substring search over the name, slug, aliases and site. A trigram index where
-- the database offers pg_trgm; where it does not (no privilege to create it),
-- the search still works as a scan and the migration does not fail.
DO $$
BEGIN
    BEGIN
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'pg_trgm not available: provider search runs without a trigram index';
    END;
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS "ModelProviderEntry_searchText_trgm_idx" ON "ModelProviderEntry" USING gin ("searchText" gin_trgm_ops)';
    END IF;
END
$$;
