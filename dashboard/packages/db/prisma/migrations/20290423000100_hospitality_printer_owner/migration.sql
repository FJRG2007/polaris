-- Ticket printers get an owner, as the menu did: "orgId" is the organization
-- whose venues use the printer, NULL the shelf of the venues with none. A
-- printer used by two shelves stays with the first and is copied for the other,
-- whose venues are pointed at the copy; one no venue uses yet goes to every
-- shelf. Queued jobs and the routes of papers already sent stay on the original.
-- Saved column matches of an install with a single shelf become that shelf's;
-- with several, whose they were is unknown and none is shown to anybody.
-- A second run does nothing.

ALTER TABLE "ReceiptPrinter" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "ReceiptPrinter_orgId_idx" ON "ReceiptPrinter"("orgId");

INSERT INTO "HospitalityImportMapping" ("key", "columns", "updatedAt")
    SELECT COALESCE(v."orgId"::text, '') || '|' || m."key", m."columns", m."updatedAt"
    FROM "HospitalityImportMapping" m
    CROSS JOIN (SELECT DISTINCT "orgId" FROM "HospitalityVenue") v
    WHERE position('|' IN m."key") = 0
        AND (SELECT count(*) FROM (SELECT DISTINCT "orgId" FROM "HospitalityVenue") s) = 1
    ON CONFLICT ("key") DO NOTHING;

DO $$
DECLARE
    -- Stands for "no organization" while working.
    legacy CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
BEGIN
    IF NOT EXISTS (SELECT 1 FROM "HospitalityVenue" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "ReceiptPrinter" WHERE "orgId" IS NOT NULL)
    THEN
        RETURN;
    END IF;

    -- Every place a venue names a printer, as one text.
    CREATE TEMP TABLE _named ON COMMIT DROP AS
        SELECT v."id", COALESCE(v."orgId", legacy) AS s,
            concat_ws(' ', v."printers"::text, v."cashDrawer"::text,
                (SELECT string_agg(t."printerId", ' ') FROM "HospitalityStation" t WHERE t."venueId" = v."id")) AS named
        FROM "HospitalityVenue" v;
    CREATE TEMP TABLE _puse (id UUID, s UUID, PRIMARY KEY (id, s)) ON COMMIT DROP;
    INSERT INTO _puse SELECT p."id", v.s FROM "ReceiptPrinter" p JOIN _named v ON position(p."id"::text IN v.named) > 0
        ON CONFLICT DO NOTHING;
    INSERT INTO _puse SELECT p."id", v.s FROM "ReceiptPrinter" p CROSS JOIN (SELECT DISTINCT s FROM _named) v
        WHERE NOT EXISTS (SELECT 1 FROM _puse u WHERE u.id = p."id")
        ON CONFLICT DO NOTHING;

    CREATE TEMP TABLE _pmap ON COMMIT DROP AS
        SELECT id AS old, s,
            CASE WHEN s = first_value(s) OVER (PARTITION BY id ORDER BY s) THEN id
                 ELSE md5(id::text || ':' || s::text)::uuid END AS new
        FROM _puse;
    CREATE INDEX ON _pmap (s, old);
    ANALYZE _pmap;

    INSERT INTO "ReceiptPrinter" SELECT r.* FROM "ReceiptPrinter" t
        JOIN _pmap k ON k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"ReceiptPrinter", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r
        ON CONFLICT ("id") DO NOTHING;
    UPDATE "ReceiptPrinter" t SET "orgId" = NULLIF(k.s, legacy) FROM _pmap k WHERE k.old = t."id" AND k.new = t."id";

    CREATE FUNCTION pg_temp.printer_shelf(doc JSONB, shelf UUID) RETURNS JSONB LANGUAGE plpgsql AS $fn$
    DECLARE
        written TEXT := doc::text;
        k RECORD;
    BEGIN
        FOR k IN SELECT old, new FROM _pmap WHERE s = shelf AND new <> old AND position(old::text IN doc::text) > 0
        LOOP
            written := replace(written, k.old::text, k.new::text);
        END LOOP;
        RETURN written::jsonb;
    END $fn$;
    UPDATE "HospitalityVenue" x SET
        "printers" = pg_temp.printer_shelf(x."printers", v.s),
        "cashDrawer" = pg_temp.printer_shelf(x."cashDrawer", v.s)
        FROM _named v WHERE v."id" = x."id"
            AND EXISTS (SELECT 1 FROM _pmap k WHERE k.s = v.s AND k.new <> k.old AND position(k.old::text IN v.named) > 0);
    UPDATE "HospitalityStation" x SET "printerId" = k.new::text FROM _named v, _pmap k
        WHERE v."id" = x."venueId" AND k.s = v.s AND k.old::text = x."printerId" AND k.new <> k.old;
    DROP FUNCTION pg_temp.printer_shelf(JSONB, UUID);
END $$;
