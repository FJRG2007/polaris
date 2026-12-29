-- The menu, stock items and suppliers get an owner: "orgId" is the organization
-- whose venues use the row, NULL the shelf of the venues with no organization.
--
-- Only adds: a nullable column and its index per table, then a backfill. Every
-- venue could sell the whole menu, so every shelf with venues ends with every
-- row: the first shelf using it keeps the row, the others get a copy and their
-- venues are pointed at it. Only an area's own dish stays with its venue's shelf
-- alone. That includes paid checks and the stock ledger, where only the id of
-- the row named changes: left as it was, one organization's history would keep
-- naming another's rows.
-- A second run does nothing.

ALTER TABLE "HospitalityCategory" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "HospitalityModifierSet" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "HospitalityStockItem" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "HospitalitySupplier" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "HospitalityCatalogChange" ADD COLUMN IF NOT EXISTS "orgId" UUID;

CREATE INDEX IF NOT EXISTS "HospitalityCategory_orgId_idx" ON "HospitalityCategory"("orgId");
CREATE INDEX IF NOT EXISTS "HospitalityModifierSet_orgId_idx" ON "HospitalityModifierSet"("orgId");
CREATE INDEX IF NOT EXISTS "HospitalityProduct_orgId_idx" ON "HospitalityProduct"("orgId");
CREATE INDEX IF NOT EXISTS "HospitalityStockItem_orgId_idx" ON "HospitalityStockItem"("orgId");
CREATE INDEX IF NOT EXISTS "HospitalitySupplier_orgId_idx" ON "HospitalitySupplier"("orgId");
CREATE INDEX IF NOT EXISTS "HospitalityCatalogChange_orgId_idx" ON "HospitalityCatalogChange"("orgId");

-- One block, so it happens whole or not at all.
DO $$
DECLARE
    -- Stands for "no organization" while working: it joins and sorts like any shelf.
    legacy CONSTANT UUID := '00000000-0000-0000-0000-000000000000';
    shelves INTEGER;
    one UUID;
    added INTEGER;
    grown INTEGER;
BEGIN
    SELECT count(*) INTO shelves FROM (SELECT DISTINCT "orgId" FROM "HospitalityVenue") s;
    IF shelves = 0
        OR EXISTS (SELECT 1 FROM "HospitalityProduct" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "HospitalityCategory" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "HospitalityStockItem" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "HospitalityModifierSet" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "HospitalitySupplier" WHERE "orgId" IS NOT NULL)
    THEN
        RETURN;
    END IF;

    -- One shelf in the whole install: everything is its own.
    IF shelves = 1 THEN
        SELECT "orgId" INTO one FROM "HospitalityVenue" LIMIT 1;
        IF one IS NULL THEN
            RETURN;
        END IF;
        UPDATE "HospitalityCategory" SET "orgId" = one;
        UPDATE "HospitalityModifierSet" SET "orgId" = one;
        UPDATE "HospitalityProduct" SET "orgId" = one;
        UPDATE "HospitalityStockItem" SET "orgId" = one;
        UPDATE "HospitalitySupplier" SET "orgId" = one;
        ALTER TABLE "HospitalityCatalogChange" DISABLE TRIGGER "HospitalityCatalogChange_append_only";
        UPDATE "HospitalityCatalogChange" SET "orgId" = one;
        ALTER TABLE "HospitalityCatalogChange" ENABLE TRIGGER "HospitalityCatalogChange_append_only";
        RETURN;
    END IF;

    CREATE TEMP TABLE _venue ON COMMIT DROP AS SELECT "id", COALESCE("orgId", legacy) AS s FROM "HospitalityVenue";
    -- "used" says the shelf's venues reach the row; it decides who keeps the original.
    CREATE TEMP TABLE _use (kind TEXT, id UUID, s UUID, used BOOLEAN NOT NULL DEFAULT TRUE, PRIMARY KEY (kind, id, s)) ON COMMIT DROP;

    -- Who uses what. An area's own product belongs to its venue alone.
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityProduct" p
        JOIN "HospitalityArea" a ON a."id" = p."areaId" JOIN _venue v ON v."id" = a."venueId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityOrderLine" l
        JOIN "HospitalityOrder" o ON o."id" = l."orderId" JOIN _venue v ON v."id" = o."venueId"
        JOIN "HospitalityProduct" p ON p."id" = l."productId" AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityGuestRound" x
        JOIN _venue v ON v."id" = x."venueId"
        CROSS JOIN LATERAL jsonb_path_query(x."lines", 'strict $.**.productId') AS r(named)
        JOIN "HospitalityProduct" p ON p."id"::text = r.named #>> '{}' AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityPriceOverride" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityProduct" p ON p."id" = x."productId" AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityStockHold" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityProduct" p ON p."id" = x."productId" AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityAreaOverride" x
        JOIN "HospitalityArea" a ON a."id" = x."areaId" JOIN _venue v ON v."id" = a."venueId"
        JOIN "HospitalityProduct" p ON p."id" = x."productId" AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityPromotion" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityProduct" p ON p."id"::text = ANY (x."productIds") AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityImportKey" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityProduct" p ON p."id" = x."targetId" AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', c."id", v.s FROM "HospitalityPromotion" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityCategory" c ON c."id"::text = ANY (x."categoryIds")
        ON CONFLICT DO NOTHING;
    -- A combo's slots name dishes and categories inside their JSON.
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityPromotion" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityProduct" p ON position(p."id"::text IN x."slots"::text) > 0 AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', c."id", v.s FROM "HospitalityPromotion" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityCategory" c ON position(c."id"::text IN x."slots"::text) > 0
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', c."id", v.s FROM "HospitalityLoyaltyProgram" x
        JOIN _venue v ON v."id" = x."groupId" JOIN "HospitalityCategory" c ON c."id" = ANY (x."stampCategoryIds")
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', c."id", v.s FROM "HospitalityRouting" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityCategory" c ON c."id" = x."categoryId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', c."id", v.s FROM "HospitalityImportKey" x
        JOIN _venue v ON v."id" = x."venueId" JOIN "HospitalityCategory" c ON c."id" = x."targetId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'item', x."itemId", v.s FROM "HospitalityStockLevel" x JOIN _venue v ON v."id" = x."venueId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT DISTINCT 'item', x."itemId", v.s FROM "HospitalityStockMovement" x JOIN _venue v ON v."id" = x."venueId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'item', l."itemId", v.s FROM "HospitalityPurchaseLine" l
        JOIN "HospitalityPurchaseOrder" o ON o."id" = l."purchaseOrderId" JOIN _venue v ON v."id" = o."venueId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'item', l."itemId", v.s FROM "HospitalityStockCountLine" l
        JOIN "HospitalityStockCount" c ON c."id" = l."countId" JOIN _venue v ON v."id" = c."venueId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'supplier', o."supplierId", v.s FROM "HospitalityPurchaseOrder" o JOIN _venue v ON v."id" = o."venueId"
        ON CONFLICT DO NOTHING;

    -- A product sold as a stock item goes where the item is used.
    INSERT INTO _use SELECT 'product', p."id", u.s FROM _use u
        JOIN "HospitalityStockItem" i ON u.kind = 'item' AND i."id" = u.id
        JOIN "HospitalityProduct" p ON p."id" = i."productId" AND p."areaId" IS NULL
        ON CONFLICT DO NOTHING;
    -- A product nothing points at follows its category's other products, else every shelf sees it, as today.
    INSERT INTO _use SELECT 'category', p."categoryId", u.s FROM _use u
        JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", u.s FROM "HospitalityProduct" p
        JOIN _use u ON u.kind = 'category' AND u.id = p."categoryId"
        WHERE p."areaId" IS NULL AND NOT EXISTS (SELECT 1 FROM _use x WHERE x.kind = 'product' AND x.id = p."id")
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", s.s FROM "HospitalityProduct" p
        CROSS JOIN (SELECT DISTINCT s FROM _venue) s
        WHERE NOT EXISTS (SELECT 1 FROM _use x WHERE x.kind = 'product' AND x.id = p."id")
        ON CONFLICT DO NOTHING;
    -- What a dish needs goes with it: its "make it a meal" combo, a set menu's dishes, and a
    -- buffet's dishes and whole categories. Until nothing more is added (a combo of a combo).
    LOOP
        INSERT INTO _use SELECT 'product', c."id", u.s FROM _use u
            JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id
            JOIN "HospitalityProduct" c ON c."id" = p."upsellId" AND c."areaId" IS NULL
            ON CONFLICT DO NOTHING;
        GET DIAGNOSTICS added = ROW_COUNT;
        INSERT INTO _use SELECT 'product', c."id", u.s FROM _use u
            JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id AND (p."setMenu" IS NOT NULL OR p."buffet" IS NOT NULL)
            JOIN "HospitalityProduct" c ON c."areaId" IS NULL AND c."id" <> p."id" AND (
                position(c."id"::text IN COALESCE(p."setMenu"::text, '')) > 0
                OR position(c."id"::text IN COALESCE(p."buffet"::text, '')) > 0
                OR position(c."categoryId"::text IN COALESCE((p."buffet" -> 'categoryIds')::text, '')) > 0)
            ON CONFLICT DO NOTHING;
        GET DIAGNOSTICS grown = ROW_COUNT;
        EXIT WHEN added + grown = 0;
    END LOOP;
    INSERT INTO _use SELECT 'category', c."id", u.s FROM _use u
        JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id
        JOIN "HospitalityCategory" c ON position(c."id"::text IN (p."buffet" -> 'categoryIds')::text) > 0
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', p."categoryId", u.s FROM _use u
        JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'category', c."id", s.s FROM "HospitalityCategory" c
        CROSS JOIN (SELECT DISTINCT s FROM _venue) s
        WHERE NOT EXISTS (SELECT 1 FROM _use x WHERE x.kind = 'category' AND x.id = c."id")
        ON CONFLICT DO NOTHING;

    -- Stock: an item goes where its product and recipes are sold; a supplier where its items and orders are.
    INSERT INTO _use SELECT 'item', i."id", u.s FROM _use u
        JOIN "HospitalityStockItem" i ON u.kind = 'product' AND i."productId" = u.id
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'item', r."itemId", u.s FROM _use u
        JOIN "HospitalityRecipe" r ON u.kind = 'product' AND r."productId" = u.id
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'item', i."id", s.s FROM "HospitalityStockItem" i
        CROSS JOIN (SELECT DISTINCT s FROM _venue) s
        WHERE NOT EXISTS (SELECT 1 FROM _use x WHERE x.kind = 'item' AND x.id = i."id")
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'supplier', i."supplierId", u.s FROM _use u
        JOIN "HospitalityStockItem" i ON u.kind = 'item' AND i."id" = u.id
        WHERE i."supplierId" IS NOT NULL
        ON CONFLICT DO NOTHING;

    -- Shared option groups go where the categories and products using them are.
    INSERT INTO _use SELECT 'set', g."id", u.s FROM _use u
        JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id
        JOIN "HospitalityModifierSet" g ON g."id"::text = ANY (p."modifierSets")
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'set', g."id", u.s FROM _use u
        JOIN "HospitalityCategory" c ON u.kind = 'category' AND c."id" = u.id
        JOIN "HospitalityModifierSet" g ON g."id"::text = ANY (c."modifierSets")
        ON CONFLICT DO NOTHING;

    -- Then every shelf gets every row it did not reach, except an area's own dish.
    INSERT INTO _use (kind, id, s, used)
        SELECT r.kind, r.id, v.s, FALSE
        FROM (
            SELECT 'product' AS kind, "id" FROM "HospitalityProduct" WHERE "areaId" IS NULL
            UNION ALL SELECT 'category', "id" FROM "HospitalityCategory"
            UNION ALL SELECT 'set', "id" FROM "HospitalityModifierSet"
            UNION ALL SELECT 'item', "id" FROM "HospitalityStockItem"
            UNION ALL SELECT 'supplier', "id" FROM "HospitalitySupplier"
        ) r
        CROSS JOIN (SELECT DISTINCT s FROM _venue) v
        ON CONFLICT DO NOTHING;

    -- The first shelf using the row (the one with no organization, when it does) keeps its id; the others get a copy.
    CREATE TEMP TABLE _map ON COMMIT DROP AS
        SELECT kind, id AS old, s,
            CASE WHEN s = first_value(s) OVER (PARTITION BY kind, id ORDER BY used DESC, s) THEN id
                 ELSE md5(id::text || ':' || s::text)::uuid END AS new
        FROM _use;
    CREATE INDEX ON _map (old, s);
    CREATE INDEX ON _map (kind, new);
    ANALYZE _map;

    INSERT INTO "HospitalityModifierSet" SELECT r.* FROM "HospitalityModifierSet" t
        JOIN _map k ON k.kind = 'set' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityModifierSet", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r
        ON CONFLICT ("id") DO NOTHING;
    INSERT INTO "HospitalityCategory" SELECT r.* FROM "HospitalityCategory" t
        JOIN _map k ON k.kind = 'category' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityCategory", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r
        ON CONFLICT ("id") DO NOTHING;
    INSERT INTO "HospitalityProduct" SELECT r.* FROM "HospitalityProduct" t
        JOIN _map k ON k.kind = 'product' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityProduct", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r
        ON CONFLICT ("id") DO NOTHING;
    INSERT INTO "HospitalitySupplier" SELECT r.* FROM "HospitalitySupplier" t
        JOIN _map k ON k.kind = 'supplier' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalitySupplier", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r
        ON CONFLICT ("id") DO NOTHING;
    -- A product is sold as one item only: the links are set aside while each shelf gets its own, so no two ever meet.
    CREATE TEMP TABLE _sold ON COMMIT DROP AS SELECT "id", "productId" AS product FROM "HospitalityStockItem" WHERE "productId" IS NOT NULL;
    UPDATE "HospitalityStockItem" SET "productId" = NULL WHERE "productId" IS NOT NULL;
    INSERT INTO "HospitalityStockItem" SELECT r.* FROM "HospitalityStockItem" t
        JOIN _map k ON k.kind = 'item' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityStockItem", to_jsonb(t) || jsonb_build_object(
            'id', k.new,
            'orgId', NULLIF(k.s, legacy),
            'productId', (SELECT p.new FROM _sold o JOIN _map p ON p.kind = 'product' AND p.old = o.product AND p.s = k.s WHERE o."id" = t."id"),
            'supplierId', COALESCE((SELECT q.new FROM _map q WHERE q.kind = 'supplier' AND q.old = t."supplierId" AND q.s = k.s), t."supplierId")
        )) r
        ON CONFLICT ("id") DO NOTHING;

    -- The originals take their owner.
    UPDATE "HospitalityModifierSet" t SET "orgId" = NULLIF(k.s, legacy) FROM _map k WHERE k.kind = 'set' AND k.old = t."id" AND k.new = t."id";
    UPDATE "HospitalityCategory" t SET "orgId" = NULLIF(k.s, legacy) FROM _map k WHERE k.kind = 'category' AND k.old = t."id" AND k.new = t."id";
    UPDATE "HospitalityProduct" t SET "orgId" = NULLIF(k.s, legacy) FROM _map k WHERE k.kind = 'product' AND k.old = t."id" AND k.new = t."id";
    UPDATE "HospitalitySupplier" t SET "orgId" = NULLIF(k.s, legacy) FROM _map k WHERE k.kind = 'supplier' AND k.old = t."id" AND k.new = t."id";
    UPDATE "HospitalityStockItem" t SET
        "orgId" = NULLIF(k.s, legacy),
        "supplierId" = COALESCE((SELECT q.new FROM _map q WHERE q.kind = 'supplier' AND q.old = t."supplierId" AND q.s = k.s), t."supplierId")
        FROM _map k WHERE k.kind = 'item' AND k.old = t."id" AND k.new = t."id";
    UPDATE "HospitalityStockItem" t SET "productId" = p.new FROM _sold o, _map k, _map p
        WHERE o."id" = t."id" AND k.kind = 'item' AND k.old = t."id" AND k.new = t."id"
            AND p.kind = 'product' AND p.old = o.product AND p.s = k.s;
    -- A link to a product that is gone stays as it was.
    UPDATE "HospitalityStockItem" t SET "productId" = o.product FROM _sold o
        WHERE o."id" = t."id" AND NOT EXISTS (SELECT 1 FROM _map p WHERE p.kind = 'product' AND p.old = o.product);

    -- Each category and product points at its own shelf's category, groups and combo.
    UPDATE "HospitalityCategory" t SET "modifierSets" = ARRAY(
            SELECT COALESCE(g.new::text, x.v) FROM unnest(t."modifierSets") WITH ORDINALITY AS x(v, n)
            LEFT JOIN _map g ON g.kind = 'set' AND g.old::text = x.v AND g.s = k.s ORDER BY x.n)
        FROM _map k WHERE k.kind = 'category' AND k.new = t."id";
    UPDATE "HospitalityProduct" t SET
        "categoryId" = COALESCE((SELECT c.new FROM _map c WHERE c.kind = 'category' AND c.old = t."categoryId" AND c.s = k.s), t."categoryId"),
        "upsellId" = COALESCE((SELECT p.new FROM _map p WHERE p.kind = 'product' AND p.old = t."upsellId" AND p.s = k.s), t."upsellId"),
        "modifierSets" = ARRAY(
            SELECT COALESCE(g.new::text, x.v) FROM unnest(t."modifierSets") WITH ORDINALITY AS x(v, n)
            LEFT JOIN _map g ON g.kind = 'set' AND g.old::text = x.v AND g.s = k.s ORDER BY x.n)
        FROM _map k WHERE k.kind = 'product' AND k.new = t."id";
    -- Ids written inside JSON: each one a shelf has a copy of is swapped for the copy.
    CREATE FUNCTION pg_temp.hospitality_shelf(doc JSONB, shelf UUID) RETURNS JSONB LANGUAGE plpgsql AS $fn$
    DECLARE
        written TEXT := doc::text;
        k RECORD;
    BEGIN
        FOR k IN
            SELECT DISTINCT x.old, x.new
            FROM regexp_matches(doc::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') AS found(id)
            JOIN _map x ON x.old = found.id[1]::uuid AND x.s = shelf AND x.new <> x.old
        LOOP
            written := replace(written, k.old::text, k.new::text);
        END LOOP;
        RETURN written::jsonb;
    END $fn$;
    UPDATE "HospitalityProduct" t SET
        "setMenu" = pg_temp.hospitality_shelf(t."setMenu", k.s),
        "buffet" = pg_temp.hospitality_shelf(t."buffet", k.s)
        FROM _map k WHERE k.kind = 'product' AND k.new = t."id" AND (t."setMenu" IS NOT NULL OR t."buffet" IS NOT NULL);
    UPDATE "HospitalityPromotion" x SET "slots" = pg_temp.hospitality_shelf(x."slots", v.s)
        FROM _venue v WHERE v."id" = x."venueId" AND x."slots" IS NOT NULL;
    -- A guest's rounds, waiting or decided.
    UPDATE "HospitalityGuestRound" x SET "lines" = pg_temp.hospitality_shelf(x."lines", v.s)
        FROM _venue v WHERE v."id" = x."venueId";

    -- Recipes: a copied product gets its own, and every recipe uses its product's shelf's items.
    INSERT INTO "HospitalityRecipe" ("id", "productId", "optionId", "itemId", "quantity", "unit")
        SELECT md5(r."id"::text || ':' || k.s::text)::uuid, k.new, r."optionId",
            COALESCE((SELECT i.new FROM _map i WHERE i.kind = 'item' AND i.old = r."itemId" AND i.s = k.s), r."itemId"),
            r."quantity", r."unit"
        FROM "HospitalityRecipe" r JOIN _map k ON k.kind = 'product' AND k.old = r."productId" AND k.new <> k.old
        ON CONFLICT ("id") DO NOTHING;
    UPDATE "HospitalityRecipe" r SET "itemId" = i.new FROM _map k, _map i
        WHERE k.kind = 'product' AND k.old = r."productId" AND k.new = r."productId"
            AND i.kind = 'item' AND i.old = r."itemId" AND i.s = k.s AND i.new <> i.old;

    -- What each venue keeps about the rows now points at its shelf's copies.
    UPDATE "HospitalityPriceOverride" x SET "productId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.kind = 'product' AND k.old = x."productId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityStockHold" x SET "productId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.kind = 'product' AND k.old = x."productId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityAreaOverride" x SET "productId" = k.new FROM "HospitalityArea" a, _venue v, _map k
        WHERE a."id" = x."areaId" AND v."id" = a."venueId" AND k.kind = 'product' AND k.old = x."productId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityRouting" x SET "categoryId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.kind = 'category' AND k.old = x."categoryId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityImportKey" x SET "targetId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.old = x."targetId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityPromotion" x SET
        "productIds" = ARRAY(SELECT COALESCE(k.new::text, y.v) FROM unnest(x."productIds") WITH ORDINALITY AS y(v, n)
            LEFT JOIN _map k ON k.kind = 'product' AND k.old::text = y.v AND k.s = v.s ORDER BY y.n),
        "categoryIds" = ARRAY(SELECT COALESCE(k.new::text, y.v) FROM unnest(x."categoryIds") WITH ORDINALITY AS y(v, n)
            LEFT JOIN _map k ON k.kind = 'category' AND k.old::text = y.v AND k.s = v.s ORDER BY y.n)
        FROM _venue v WHERE v."id" = x."venueId";
    UPDATE "HospitalityLoyaltyProgram" x SET "stampCategoryIds" = ARRAY(
            SELECT COALESCE(k.new, y.v) FROM unnest(x."stampCategoryIds") WITH ORDINALITY AS y(v, n)
            LEFT JOIN _map k ON k.kind = 'category' AND k.old = y.v AND k.s = v.s ORDER BY y.n)
        FROM _venue v WHERE v."id" = x."groupId";
    UPDATE "HospitalityStockLevel" x SET "itemId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.kind = 'item' AND k.old = x."itemId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityPurchaseOrder" x SET "supplierId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.kind = 'supplier' AND k.old = x."supplierId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityPurchaseLine" x SET "itemId" = k.new FROM "HospitalityPurchaseOrder" o, _venue v, _map k
        WHERE o."id" = x."purchaseOrderId" AND v."id" = o."venueId" AND k.kind = 'item' AND k.old = x."itemId" AND k.s = v.s AND k.new <> k.old;
    UPDATE "HospitalityStockCountLine" x SET "itemId" = k.new FROM "HospitalityStockCount" c, _venue v, _map k
        WHERE c."id" = x."countId" AND v."id" = c."venueId" AND k.kind = 'item' AND k.old = x."itemId" AND k.s = v.s AND k.new <> k.old;
    -- Every check, closed ones too: their lines keep their own names, quantities and prices,
    -- and the paid-line guard allows the id of the product named to change.
    UPDATE "HospitalityOrderLine" x SET "productId" = k.new FROM "HospitalityOrder" o, _venue v, _map k
        WHERE o."id" = x."orderId" AND v."id" = o."venueId"
            AND k.kind = 'product' AND k.old = x."productId" AND k.s = v.s AND k.new <> k.old;
    -- The stock ledger is append-only: it is opened for the item's id alone, within this transaction.
    ALTER TABLE "HospitalityStockMovement" DISABLE TRIGGER "HospitalityStockMovement_append_only";
    UPDATE "HospitalityStockMovement" x SET "itemId" = k.new FROM _venue v, _map k
        WHERE v."id" = x."venueId" AND k.kind = 'item' AND k.old = x."itemId" AND k.s = v.s AND k.new <> k.old;
    ALTER TABLE "HospitalityStockMovement" ENABLE TRIGGER "HospitalityStockMovement_append_only";

    -- The menu's change log goes to the shelf of the venue it was made for, else of a product it
    -- names, and names that shelf's copies, so its undo works there and nobody else reads it.
    ALTER TABLE "HospitalityCatalogChange" DISABLE TRIGGER "HospitalityCatalogChange_append_only";
    CREATE TEMP TABLE _change ON COMMIT DROP AS
        SELECT x."id", COALESCE(
            (SELECT v.s FROM _venue v WHERE v."id"::text = COALESCE(x."payload" ->> 'venueId', x."payload" ->> 'targetId')),
            (SELECT k.s FROM regexp_matches(x."payload"::text, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'g') AS found(id)
                JOIN _map k ON k.kind = 'product' AND k.old = found.id[1]::uuid ORDER BY k.new <> k.old, k.s LIMIT 1),
            legacy) AS s
        FROM "HospitalityCatalogChange" x;
    -- An undo sits with the change it undid.
    UPDATE _change u SET s = o.s FROM "HospitalityCatalogChange" x, _change o WHERE x."id" = u."id" AND o."id" = x."revertsId";
    UPDATE "HospitalityCatalogChange" x SET "orgId" = NULLIF(c.s, legacy), "payload" = pg_temp.hospitality_shelf(x."payload", c.s)
        FROM _change c WHERE c."id" = x."id";
    ALTER TABLE "HospitalityCatalogChange" ENABLE TRIGGER "HospitalityCatalogChange_append_only";
    DROP FUNCTION pg_temp.hospitality_shelf(JSONB, UUID);
END $$;
