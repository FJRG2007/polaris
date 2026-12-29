-- Every Hospitality row as it is now, minus the owner column, kept aside in "snap".
DROP SCHEMA IF EXISTS snap CASCADE;
CREATE SCHEMA snap;
CREATE TABLE snap.row (tbl TEXT NOT NULL, doc JSONB NOT NULL);
DO $$
DECLARE t TEXT;
BEGIN
    FOR t IN SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'Hospitality%' LOOP
        EXECUTE format('INSERT INTO snap.row SELECT %L, to_jsonb(x) - ''orgId'' FROM public.%I x', t, t);
    END LOOP;
END $$;
