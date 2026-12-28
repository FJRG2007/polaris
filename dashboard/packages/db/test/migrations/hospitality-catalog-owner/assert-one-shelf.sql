-- One shelf in the whole install (psql -v org=<uuid>, or empty for no
-- organization): every row is its own, and nothing else about any row changes.
CREATE TEMP TABLE want AS SELECT NULLIF(:'org', '')::uuid AS org;
CREATE TEMP TABLE failure (what TEXT);
CREATE TEMP TABLE after (tbl TEXT, doc JSONB);
DO $$
DECLARE t TEXT;
BEGIN
    FOR t IN SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'Hospitality%' LOOP
        EXECUTE format('INSERT INTO after SELECT %L, to_jsonb(x) - ''orgId'' FROM public.%I x', t, t);
    END LOOP;
END $$;
-- The venue keeps its orgId out of the comparison on both sides, like every other row.
INSERT INTO failure SELECT 'changed or gone: ' || tbl || ' ' || doc::text FROM (SELECT tbl, doc FROM snap.row EXCEPT ALL SELECT tbl, doc FROM after) x;
INSERT INTO failure SELECT 'new or changed: ' || tbl || ' ' || doc::text FROM (SELECT tbl, doc FROM after EXCEPT ALL SELECT tbl, doc FROM snap.row) x;
DO $$
DECLARE t TEXT; n BIGINT;
BEGIN
    FOREACH t IN ARRAY ARRAY['Category', 'ModifierSet', 'Product', 'StockItem', 'Supplier', 'CatalogChange'] LOOP
        EXECUTE format('SELECT count(*) FROM %I WHERE "orgId" IS DISTINCT FROM (SELECT org FROM want)', 'Hospitality' || t) INTO n;
        IF n > 0 THEN INSERT INTO failure VALUES (t || ': ' || n || ' rows on the wrong shelf'); END IF;
    END LOOP;
END $$;
SELECT what FROM failure ORDER BY what;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM failure) THEN RAISE EXCEPTION '% assertion(s) failed', (SELECT count(*) FROM failure); END IF;
END $$;
