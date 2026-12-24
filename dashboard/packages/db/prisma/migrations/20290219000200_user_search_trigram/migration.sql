-- Substring search over people's names and usernames (the organization invite
-- field, every people picker). A trigram index where the database offers
-- pg_trgm; where it does not (no privilege to create it), the search still
-- works as a scan and the migration does not fail. To reverse: drop both indexes.
DO $$
BEGIN
    BEGIN
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'pg_trgm not available: people search runs without a trigram index';
    END;
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS "User_name_trgm_idx" ON "User" USING gin ("name" gin_trgm_ops)';
        EXECUTE 'CREATE INDEX IF NOT EXISTS "User_username_trgm_idx" ON "User" USING gin ("username" gin_trgm_ops)';
    END IF;
END
$$;
