-- What the devices screen searches: name, model and zone as `normalizeSearchText`
-- compares them. The combining marks are written as escapes of the regex engine.
ALTER TABLE "PlaceDevice" ADD COLUMN IF NOT EXISTS "searchText" TEXT NOT NULL DEFAULT '';

CREATE OR REPLACE FUNCTION place_device_search_text() RETURNS trigger AS $$
BEGIN
    NEW."searchText" := regexp_replace(
        lower(regexp_replace(
            normalize(concat_ws(' ', NEW."name", NEW."model", NEW."zone"), NFD),
            '[\u0300-\u036f\u0483-\u0489\u0591-\u05bd\u0610-\u061a\u064b-\u065f\u0670\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\u3099\u309a\ufe20-\ufe2f]+',
            '', 'g'
        )),
        '[\s_]+', ' ', 'g'
    );
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "PlaceDevice_searchText" ON "PlaceDevice";
CREATE TRIGGER "PlaceDevice_searchText" BEFORE INSERT OR UPDATE OF "name", "model", "zone", "searchText" ON "PlaceDevice"
    FOR EACH ROW EXECUTE FUNCTION place_device_search_text();

-- Backfill: naming the column in the update is what runs the trigger.
UPDATE "PlaceDevice" SET "searchText" = '' WHERE "searchText" = '';
