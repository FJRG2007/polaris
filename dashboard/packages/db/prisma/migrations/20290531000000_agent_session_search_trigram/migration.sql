-- Substring search over the text of Code sessions. A trigram index where the
-- database offers pg_trgm; where it does not, the search still works as a
-- time-bounded scan and the migration does not fail. To reverse: drop both indexes.
DO $$
BEGIN
    BEGIN
        CREATE EXTENSION IF NOT EXISTS pg_trgm;
    EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'pg_trgm not available: session search runs without a trigram index';
    END;
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
        EXECUTE 'CREATE INDEX IF NOT EXISTS "AgentSessionMessage_body_trgm_idx" ON "AgentSessionMessage" USING gin ("body" gin_trgm_ops) WHERE "kind" IN (''text'', ''tool'', ''result'')';
        EXECUTE 'CREATE INDEX IF NOT EXISTS "AgentSession_title_trgm_idx" ON "AgentSession" USING gin ("title" gin_trgm_ops)';
    END IF;
END
$$;
