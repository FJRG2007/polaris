-- Every Hospitality row, owner included, one line each in a stable order.
CREATE TEMP TABLE dump (line TEXT);
DO $$
DECLARE t TEXT;
BEGIN
    FOR t IN SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'Hospitality%' LOOP
        EXECUTE format('INSERT INTO dump SELECT %L || to_jsonb(x)::text FROM public.%I x', t || ' ', t);
    END LOOP;
END $$;
INSERT INTO dump SELECT 'ReceiptPrinter ' || to_jsonb(x)::text FROM "ReceiptPrinter" x;
SELECT line FROM dump ORDER BY line COLLATE "C";
