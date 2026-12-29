-- The upgraded multi-tenant install. Every failure is listed, then the script fails.
\i expected.sql
CREATE TEMP TABLE failure (what TEXT);
CREATE TEMP TABLE shelf (label TEXT, org UUID);
INSERT INTO shelf VALUES ('L', NULL), ('A', 'aaaaaaaa-0000-4000-8000-000000000000'), ('B', 'bbbbbbbb-0000-4000-8000-000000000000');

CREATE TEMP VIEW owned AS
    SELECT 'Category' AS kind, "id", "name", "orgId" FROM "HospitalityCategory"
    UNION ALL SELECT 'ModifierSet', "id", "name", "orgId" FROM "HospitalityModifierSet"
    UNION ALL SELECT 'Product', "id", "name", "orgId" FROM "HospitalityProduct"
    UNION ALL SELECT 'StockItem', "id", "name", "orgId" FROM "HospitalityStockItem"
    UNION ALL SELECT 'Supplier', "id", "name", "orgId" FROM "HospitalitySupplier";

-- Each row is on exactly the expected shelves, once on each (so the number of copies is right).
INSERT INTO failure
    SELECT format('%s %s: on shelves %s, expected %s', e.kind, e.name, COALESCE(got.shelves, '-'), e.shelves)
    FROM expected e
    LEFT JOIN LATERAL (
        SELECT string_agg(s.label, '' ORDER BY array_position(ARRAY['L', 'A', 'B'], s.label)) AS shelves
        FROM owned o JOIN shelf s ON s.org IS NOT DISTINCT FROM o."orgId" WHERE o.kind = e.kind AND o."name" = e.name
    ) got ON TRUE
    WHERE got.shelves IS DISTINCT FROM e.shelves;
INSERT INTO failure
    SELECT format('%s %s: a row nobody expected', o.kind, o."name") FROM owned o
    WHERE NOT EXISTS (SELECT 1 FROM expected e WHERE e.kind = o.kind AND e.name = o."name");
-- The original keeps its id, on the first shelf that uses it.
INSERT INTO failure
    SELECT format('%s %s: the original id is not on shelf %s', e.kind, e.name, e.keeper)
    FROM expected e JOIN shelf s ON s.label = e.keeper
    WHERE NOT EXISTS (SELECT 1 FROM owned o WHERE o.kind = e.kind AND o."id" = e.original AND o."orgId" IS NOT DISTINCT FROM s.org);

-- Every shelf holds, by content, exactly the menu, stock and suppliers there were
-- before: apart from ids and what they point at. An area's own dish is its
-- venue's alone (the expected shelves above say where it goes).
CREATE TEMP VIEW now_row AS
    SELECT 'HospitalityProduct' AS tbl, "orgId", to_jsonb(x) AS doc FROM "HospitalityProduct" x
    UNION ALL SELECT 'HospitalityCategory', "orgId", to_jsonb(x) FROM "HospitalityCategory" x
    UNION ALL SELECT 'HospitalityModifierSet', "orgId", to_jsonb(x) FROM "HospitalityModifierSet" x
    UNION ALL SELECT 'HospitalityStockItem', "orgId", to_jsonb(x) FROM "HospitalityStockItem" x
    UNION ALL SELECT 'HospitalitySupplier', "orgId", to_jsonb(x) FROM "HospitalitySupplier" x;
CREATE TEMP VIEW pointers AS SELECT ARRAY['id', 'orgId', 'categoryId', 'upsellId', 'modifierSets', 'setMenu', 'buffet', 'productId', 'supplierId'] AS keys;
CREATE TEMP VIEW was AS
    SELECT b.tbl, b.doc - p.keys AS doc FROM snap.row b, pointers p
    WHERE b.tbl IN (SELECT tbl FROM now_row) AND b.doc ->> 'areaId' IS NULL;
CREATE TEMP VIEW held AS
    SELECT s.label, n.tbl, n.doc - p.keys AS doc FROM shelf s JOIN now_row n ON n."orgId" IS NOT DISTINCT FROM s.org, pointers p
    WHERE n.doc ->> 'areaId' IS NULL;
INSERT INTO failure
    SELECT format('shelf %s is missing %s %s', s.label, x.tbl, x.doc ->> 'name') FROM shelf s
    CROSS JOIN LATERAL (SELECT tbl, doc FROM was EXCEPT ALL SELECT tbl, doc FROM held h WHERE h.label = s.label) x;
INSERT INTO failure
    SELECT format('shelf %s has an extra or changed %s %s', s.label, x.tbl, x.doc ->> 'name') FROM shelf s
    CROSS JOIN LATERAL (SELECT tbl, doc FROM held h WHERE h.label = s.label EXCEPT ALL SELECT tbl, doc FROM was) x;

-- Every reference: who points (and the shelf it is on), and the row it names.
-- Closed checks and the stock ledger included.
CREATE TEMP TABLE ref (who TEXT, org UUID, kind TEXT, target UUID);
CREATE TEMP VIEW venue AS SELECT "id", "orgId" FROM "HospitalityVenue";
INSERT INTO ref SELECT 'product.categoryId ' || "name", "orgId", 'Category', "categoryId" FROM "HospitalityProduct";
INSERT INTO ref SELECT 'product.upsellId ' || "name", "orgId", 'Product', "upsellId" FROM "HospitalityProduct" WHERE "upsellId" IS NOT NULL;
INSERT INTO ref SELECT 'product.modifierSets ' || "name", "orgId", 'ModifierSet', s::uuid FROM "HospitalityProduct", unnest("modifierSets") s;
INSERT INTO ref SELECT 'category.modifierSets ' || "name", "orgId", 'ModifierSet', s::uuid FROM "HospitalityCategory", unnest("modifierSets") s;
INSERT INTO ref SELECT 'product.setMenu ' || "name", "orgId", 'Product', (r #>> '{}')::uuid FROM "HospitalityProduct", jsonb_path_query("setMenu", 'strict $.**.productId') r;
INSERT INTO ref SELECT 'product.buffet.productIds ' || "name", "orgId", 'Product', r::uuid FROM "HospitalityProduct", jsonb_array_elements_text("buffet" -> 'productIds') r;
INSERT INTO ref SELECT 'product.buffet.categoryIds ' || "name", "orgId", 'Category', r::uuid FROM "HospitalityProduct", jsonb_array_elements_text("buffet" -> 'categoryIds') r;
INSERT INTO ref SELECT 'stockItem.productId ' || "name", "orgId", 'Product', "productId" FROM "HospitalityStockItem" WHERE "productId" IS NOT NULL;
INSERT INTO ref SELECT 'stockItem.supplierId ' || "name", "orgId", 'Supplier', "supplierId" FROM "HospitalityStockItem" WHERE "supplierId" IS NOT NULL;
INSERT INTO ref SELECT 'recipe.itemId ' || p."name", p."orgId", 'StockItem', r."itemId" FROM "HospitalityRecipe" r JOIN "HospitalityProduct" p ON p."id" = r."productId";
INSERT INTO ref SELECT 'recipe.productId', i."orgId", 'Product', r."productId" FROM "HospitalityRecipe" r JOIN "HospitalityStockItem" i ON i."id" = r."itemId";
INSERT INTO ref SELECT 'priceOverride', v."orgId", 'Product', x."productId" FROM "HospitalityPriceOverride" x JOIN venue v ON v."id" = x."venueId";
INSERT INTO ref SELECT 'stockHold', v."orgId", 'Product', x."productId" FROM "HospitalityStockHold" x JOIN venue v ON v."id" = x."venueId";
INSERT INTO ref SELECT 'areaOverride', v."orgId", 'Product', x."productId" FROM "HospitalityAreaOverride" x JOIN "HospitalityArea" a ON a."id" = x."areaId" JOIN venue v ON v."id" = a."venueId";
INSERT INTO ref SELECT 'routing', v."orgId", 'Category', x."categoryId" FROM "HospitalityRouting" x JOIN venue v ON v."id" = x."venueId";
INSERT INTO ref SELECT 'importKey ' || x."entity", v."orgId", initcap(x."entity"), x."targetId" FROM "HospitalityImportKey" x JOIN venue v ON v."id" = x."venueId";
INSERT INTO ref SELECT 'promotion.productIds', v."orgId", 'Product', r::uuid FROM "HospitalityPromotion" x JOIN venue v ON v."id" = x."venueId", unnest(x."productIds") r;
INSERT INTO ref SELECT 'promotion.categoryIds', v."orgId", 'Category', r::uuid FROM "HospitalityPromotion" x JOIN venue v ON v."id" = x."venueId", unnest(x."categoryIds") r;
INSERT INTO ref SELECT 'promotion.slots.productIds', v."orgId", 'Product', (r #>> '{}')::uuid FROM "HospitalityPromotion" x JOIN venue v ON v."id" = x."venueId", jsonb_path_query(x."slots", 'strict $[*].productIds[*]') r;
INSERT INTO ref SELECT 'promotion.slots.categoryIds', v."orgId", 'Category', (r #>> '{}')::uuid FROM "HospitalityPromotion" x JOIN venue v ON v."id" = x."venueId", jsonb_path_query(x."slots", 'strict $[*].categoryIds[*]') r;
INSERT INTO ref SELECT 'loyalty.stampCategoryIds', v."orgId", 'Category', r FROM "HospitalityLoyaltyProgram" x JOIN venue v ON v."id" = x."groupId", unnest(x."stampCategoryIds") r;
INSERT INTO ref SELECT 'guestRound.lines', v."orgId", 'Product', (r #>> '{}')::uuid FROM "HospitalityGuestRound" x JOIN venue v ON v."id" = x."venueId", jsonb_path_query(x."lines", 'strict $[*].productId') r;
INSERT INTO ref SELECT 'stockLevel', v."orgId", 'StockItem', x."itemId" FROM "HospitalityStockLevel" x JOIN venue v ON v."id" = x."venueId";
INSERT INTO ref SELECT 'purchaseOrder', v."orgId", 'Supplier', x."supplierId" FROM "HospitalityPurchaseOrder" x JOIN venue v ON v."id" = x."venueId";
INSERT INTO ref SELECT 'purchaseLine', v."orgId", 'StockItem', l."itemId" FROM "HospitalityPurchaseLine" l JOIN "HospitalityPurchaseOrder" o ON o."id" = l."purchaseOrderId" JOIN venue v ON v."id" = o."venueId";
INSERT INTO ref SELECT 'stockCountLine', v."orgId", 'StockItem', l."itemId" FROM "HospitalityStockCountLine" l JOIN "HospitalityStockCount" c ON c."id" = l."countId" JOIN venue v ON v."id" = c."venueId";
INSERT INTO ref SELECT 'order line ' || o."status", v."orgId", 'Product', l."productId" FROM "HospitalityOrderLine" l JOIN "HospitalityOrder" o ON o."id" = l."orderId" JOIN venue v ON v."id" = o."venueId" WHERE l."productId" IS NOT NULL;
INSERT INTO ref SELECT 'stockMovement', v."orgId", 'StockItem', x."itemId" FROM "HospitalityStockMovement" x JOIN venue v ON v."id" = x."venueId";
-- The change log names the rows of its own shelf (a copy's source and target venues are not rows of it).
INSERT INTO ref SELECT 'change ' || c."kind", c."orgId", o.kind, o."id" FROM "HospitalityCatalogChange" c JOIN owned o ON position(o."id"::text IN c."payload"::text) > 0;

INSERT INTO failure
    SELECT format('%s (%s): %s', r.who, COALESCE(s.label, '?'),
        CASE WHEN o."id" IS NULL THEN 'names a ' || r.kind || ' that does not exist' ELSE 'names another shelf''s ' || r.kind || ' ' || o."name" END)
    FROM ref r LEFT JOIN owned o ON o.kind = r.kind AND o."id" = r.target LEFT JOIN shelf s ON s.org IS NOT DISTINCT FROM r.org
    WHERE o."id" IS NULL OR o."orgId" IS DISTINCT FROM r.org;

-- Nothing was lost: only the owned rows and the recipes of copies may be more than before.
INSERT INTO failure
    SELECT format('%s: %s rows before, %s after', b.tbl, b.n, a.n)
    FROM (SELECT tbl, count(*) AS n FROM snap.row GROUP BY tbl) b
    CROSS JOIN LATERAL (SELECT (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I', b.tbl), false, true, '')))[1]::text::bigint AS n) a
    WHERE a.n < b.n OR (a.n <> b.n AND b.tbl NOT IN ('HospitalityCategory', 'HospitalityModifierSet', 'HospitalityProduct', 'HospitalityStockItem', 'HospitalitySupplier', 'HospitalityRecipe'));
INSERT INTO failure SELECT 'stockItem.productId: the resale link is not on every shelf that has the product'
    WHERE (SELECT count("productId") FROM "HospitalityStockItem" WHERE "name" = 'I_resale') <> 3;
-- Recipes: each copy of a product carries its original's.
INSERT INTO failure
    SELECT format('recipes of %s (%s): %s', p."name", p."id", count(r."id"))
    FROM "HospitalityProduct" p LEFT JOIN "HospitalityRecipe" r ON r."productId" = p."id"
    WHERE p."name" IN ('P_shared', 'P_a') GROUP BY p."id", p."name" HAVING count(r."id") <> CASE p."name" WHEN 'P_shared' THEN 2 ELSE 1 END;

-- History: apart from the id of the row named, paid checks and the stock ledger are what they were.
INSERT INTO failure
    SELECT 'history changed: ' || b.tbl || ' ' || (b.doc ->> 'id') FROM snap.row b
    WHERE (b.tbl = 'HospitalityStockMovement' AND NOT EXISTS (SELECT 1 FROM "HospitalityStockMovement" m WHERE to_jsonb(m) - 'itemId' = b.doc - 'itemId'))
       OR (b.tbl = 'HospitalityOrder' AND NOT EXISTS (SELECT 1 FROM "HospitalityOrder" o WHERE to_jsonb(o) = b.doc))
       OR (b.tbl = 'HospitalityOrderLine'
            AND EXISTS (SELECT 1 FROM "HospitalityOrder" o WHERE o."id"::text = b.doc ->> 'orderId' AND o."status" = 'paid')
            AND NOT EXISTS (SELECT 1 FROM "HospitalityOrderLine" l WHERE to_jsonb(l) - 'productId' = b.doc - 'productId'));
-- A repointed movement names the copy of what it named, not some other row.
INSERT INTO failure
    SELECT 'history names another item: ' || (b.doc ->> 'id') FROM snap.row b
    JOIN "HospitalityStockMovement" m ON b.tbl = 'HospitalityStockMovement' AND m."id"::text = b.doc ->> 'id'
    JOIN "HospitalityStockItem" was ON was."id"::text = b.doc ->> 'itemId'
    JOIN "HospitalityStockItem" moved ON moved."id" = m."itemId"
    WHERE was."name" <> moved."name";
DO $$
BEGIN
    BEGIN
        UPDATE "HospitalityStockMovement" SET "kind" = "kind";
        INSERT INTO failure VALUES ('the stock ledger is no longer append-only');
    EXCEPTION WHEN check_violation OR raise_exception THEN
        NULL;
    END;
END $$;

-- The change log: every entry is on the expected shelf, and still append-only.
INSERT INTO failure
    SELECT format('change %s %s: on shelf %s, expected %s', c."kind", c."id", s.label, e.shelf)
    FROM expected_change e JOIN "HospitalityCatalogChange" c ON c."id" = e.id JOIN shelf s ON s.org IS NOT DISTINCT FROM c."orgId"
    WHERE s.label <> e.shelf;
DO $$
BEGIN
    BEGIN
        UPDATE "HospitalityCatalogChange" SET "kind" = "kind";
        INSERT INTO failure VALUES ('the change log is no longer append-only');
    EXCEPTION WHEN check_violation OR raise_exception THEN
        NULL;
    END;
END $$;

-- Printers: on the shelves that use them, one nobody used on every shelf, the
-- original kept by the first; each venue names the same ones, on its own shelf.
INSERT INTO failure
    SELECT format('printer %s: on shelves %s, expected %s', e.name, COALESCE(got.shelves, '-'), e.shelves)
    FROM (VALUES ('PR_shared', 'LAB'), ('PR_a', 'A'), ('PR_b', 'B'), ('PR_unused', 'LAB')) e(name, shelves)
    LEFT JOIN LATERAL (
        SELECT string_agg(s.label, '' ORDER BY array_position(ARRAY['L', 'A', 'B'], s.label)) AS shelves
        FROM "ReceiptPrinter" p JOIN shelf s ON s.org IS NOT DISTINCT FROM p."orgId" WHERE p."name" = e.name
    ) got ON TRUE
    WHERE got.shelves IS DISTINCT FROM e.shelves;
INSERT INTO failure
    SELECT format('printer %s: the original is not on shelf %s', e.name, e.keeper)
    FROM (VALUES ('PR_shared', '0000000e-0000-4000-8000-000000000001'::uuid, 'L'), ('PR_a', '0000000e-0000-4000-8000-000000000002', 'A'),
        ('PR_b', '0000000e-0000-4000-8000-000000000003', 'B'), ('PR_unused', '0000000e-0000-4000-8000-000000000004', 'L')) e(name, id, keeper)
    JOIN shelf s ON s.label = e.keeper
    WHERE NOT EXISTS (SELECT 1 FROM "ReceiptPrinter" p WHERE p."id" = e.id AND p."orgId" IS NOT DISTINCT FROM s.org);
CREATE TEMP TABLE named AS
    SELECT v."name" AS venue, v."orgId", 'till' AS place, v."printers" ->> 'till' AS id FROM "HospitalityVenue" v WHERE v."printers" ? 'till'
    UNION ALL SELECT v."name", v."orgId", 'backup from', b.key FROM "HospitalityVenue" v, jsonb_each_text(v."printers" -> 'backup') b
    UNION ALL SELECT v."name", v."orgId", 'backup to', b.value FROM "HospitalityVenue" v, jsonb_each_text(v."printers" -> 'backup') b
    UNION ALL SELECT v."name", v."orgId", 'virtual', x ->> 'printerId' FROM "HospitalityVenue" v, jsonb_array_elements(v."printers" -> 'virtual') x
    UNION ALL SELECT v."name", v."orgId", 'drawer', v."cashDrawer" ->> 'printerId' FROM "HospitalityVenue" v WHERE v."cashDrawer" ->> 'printerId' IS NOT NULL
    UNION ALL SELECT v."name", v."orgId", 'station', t."printerId" FROM "HospitalityStation" t JOIN "HospitalityVenue" v ON v."id" = t."venueId" WHERE t."printerId" IS NOT NULL;
CREATE TEMP TABLE named_want (venue TEXT, place TEXT, printer TEXT);
INSERT INTO named_want VALUES
    ('V_a1', 'till', 'PR_shared'), ('V_a1', 'backup from', 'PR_shared'), ('V_a1', 'backup to', 'PR_a'), ('V_a1', 'station', 'PR_a'),
    ('V_a2', 'till', 'PR_a'),
    ('V_b', 'till', 'PR_shared'), ('V_b', 'virtual', 'PR_shared'), ('V_b', 'drawer', 'PR_b'), ('V_b', 'station', 'PR_shared'),
    ('V_l', 'drawer', 'PR_shared');
CREATE TEMP VIEW named_got AS
    SELECT n.venue, n.place, p."name" AS printer FROM named n JOIN "ReceiptPrinter" p ON p."id"::text = n.id AND p."orgId" IS NOT DISTINCT FROM n."orgId";
INSERT INTO failure SELECT format('%s %s: no longer names %s of its own shelf', venue, place, printer) FROM (SELECT * FROM named_want EXCEPT ALL SELECT * FROM named_got) x;
INSERT INTO failure SELECT 'a venue names a printer of another shelf or none' WHERE (SELECT count(*) FROM named) <> (SELECT count(*) FROM named_got);
-- With several shelves, whose a saved column match was is unknown: no copy for anybody.
INSERT INTO failure SELECT 'column match given away: ' || "key" FROM "HospitalityImportMapping" WHERE "key" <> 'csv:abc';

SELECT what FROM failure ORDER BY what;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM failure) THEN RAISE EXCEPTION '% assertion(s) failed', (SELECT count(*) FROM failure); END IF;
END $$;
