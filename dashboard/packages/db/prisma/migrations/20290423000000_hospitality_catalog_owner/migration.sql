-- The menu, stock items and suppliers get an owner: "orgId" is the organization
-- whose venues use the row, NULL the shelf of the venues with no organization.
--
-- Only adds: a nullable column and its index per table, then a backfill from the
-- venues that use each row. A row used on two shelves stays with one and is
-- copied for the other, whose venues are pointed at the copy. Paid checks and
-- the stock ledger are history and are not rewritten. A second run does nothing.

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
    m RECORD;
BEGIN
    SELECT count(*) INTO shelves FROM (SELECT DISTINCT "orgId" FROM "HospitalityVenue") s;
    IF shelves = 0
        OR EXISTS (SELECT 1 FROM "HospitalityProduct" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "HospitalityCategory" WHERE "orgId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "HospitalityStockItem" WHERE "orgId" IS NOT NULL)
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
    CREATE TEMP TABLE _use (kind TEXT, id UUID, s UUID, PRIMARY KEY (kind, id, s)) ON COMMIT DROP;

    -- Who uses what. An area's own product belongs to its venue alone.
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityProduct" p
        JOIN "HospitalityArea" a ON a."id" = p."areaId" JOIN _venue v ON v."id" = a."venueId"
        ON CONFLICT DO NOTHING;
    INSERT INTO _use SELECT 'product', p."id", v.s FROM "HospitalityOrderLine" l
        JOIN "HospitalityOrder" o ON o."id" = l."orderId" JOIN _venue v ON v."id" = o."venueId"
        JOIN "HospitalityProduct" p ON p."id" = l."productId" AND p."areaId" IS NULL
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
    -- A set menu's dishes and a product's "make it a meal" combo go with it (twice: a combo of a combo).
    FOR i IN 1..2 LOOP
        INSERT INTO _use SELECT 'product', c."id", u.s FROM _use u
            JOIN "HospitalityProduct" p ON u.kind = 'product' AND p."id" = u.id
            JOIN "HospitalityProduct" c ON c."areaId" IS NULL
                AND (c."id" = p."upsellId" OR (p."setMenu" IS NOT NULL AND position(c."id"::text IN p."setMenu"::text) > 0))
            ON CONFLICT DO NOTHING;
    END LOOP;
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
    INSERT INTO _use SELECT 'supplier', p."id", s.s FROM "HospitalitySupplier" p
        CROSS JOIN (SELECT DISTINCT s FROM _venue) s
        WHERE NOT EXISTS (SELECT 1 FROM _use x WHERE x.kind = 'supplier' AND x.id = p."id")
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
    INSERT INTO _use SELECT 'set', g."id", s.s FROM "HospitalityModifierSet" g
        CROSS JOIN (SELECT DISTINCT s FROM _venue) s
        WHERE NOT EXISTS (SELECT 1 FROM _use x WHERE x.kind = 'set' AND x.id = g."id")
        ON CONFLICT DO NOTHING;

    -- The first shelf (the one with no organization, when it uses the row) keeps the row's id; the others get a copy.
    CREATE TEMP TABLE _map ON COMMIT DROP AS
        SELECT kind, id AS old, s,
            CASE WHEN s = first_value(s) OVER (PARTITION BY kind, id ORDER BY s) THEN id
                 ELSE md5(id::text || ':' || s::text)::uuid END AS new
        FROM _use;
    CREATE INDEX ON _map (kind, old, s);
    CREATE INDEX ON _map (kind, new);

    INSERT INTO "HospitalityModifierSet" SELECT r.* FROM "HospitalityModifierSet" t
        JOIN _map k ON k.kind = 'set' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityModifierSet", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r;
    INSERT INTO "HospitalityCategory" SELECT r.* FROM "HospitalityCategory" t
        JOIN _map k ON k.kind = 'category' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityCategory", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r;
    INSERT INTO "HospitalityProduct" SELECT r.* FROM "HospitalityProduct" t
        JOIN _map k ON k.kind = 'product' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalityProduct", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r;
    INSERT INTO "HospitalitySupplier" SELECT r.* FROM "HospitalitySupplier" t
        JOIN _map k ON k.kind = 'supplier' AND k.old = t."id" AND k.new <> k.old
        CROSS JOIN LATERAL jsonb_populate_record(NULL::"HospitalitySupplier", to_jsonb(t) || jsonb_build_object('id', k.new, 'orgId', NULLIF(k.s, legacy))) r;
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
        )) r;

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
    FOR m IN SELECT old, new, s FROM _map WHERE kind = 'product' AND new <> old LOOP
        UPDATE "HospitalityProduct" SET "setMenu" = replace("setMenu"::text, m.old::text, m.new::text)::jsonb
            WHERE "orgId" IS NOT DISTINCT FROM NULLIF(m.s, legacy) AND position(m.old::text IN "setMenu"::text) > 0;
    END LOOP;

    -- Recipes: a copied product gets its own, and every recipe uses its product's shelf's items.
    INSERT INTO "HospitalityRecipe" ("id", "productId", "optionId", "itemId", "quantity", "unit")
        SELECT md5(r."id"::text || ':' || k.s::text)::uuid, k.new, r."optionId",
            COALESCE((SELECT i.new FROM _map i WHERE i.kind = 'item' AND i.old = r."itemId" AND i.s = k.s), r."itemId"),
            r."quantity", r."unit"
        FROM "HospitalityRecipe" r JOIN _map k ON k.kind = 'product' AND k.old = r."productId" AND k.new <> k.old;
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
    -- Open checks only: a paid one cannot change, and carries its own names and prices.
    UPDATE "HospitalityOrderLine" x SET "productId" = k.new FROM "HospitalityOrder" o, _venue v, _map k
        WHERE o."id" = x."orderId" AND o."status" IN ('open', 'billed') AND v."id" = o."venueId"
            AND k.kind = 'product' AND k.old = x."productId" AND k.s = v.s AND k.new <> k.old;

    -- The menu's change log follows a product it names, so its undo stays with that menu.
    ALTER TABLE "HospitalityCatalogChange" DISABLE TRIGGER "HospitalityCatalogChange_append_only";
    UPDATE "HospitalityCatalogChange" x SET "orgId" = (
        SELECT NULLIF(k.s, legacy) FROM _map k
        WHERE k.kind = 'product' AND k.new = k.old AND position(k.old::text IN x."payload"::text) > 0
        ORDER BY k.s LIMIT 1);
    ALTER TABLE "HospitalityCatalogChange" ENABLE TRIGGER "HospitalityCatalogChange_append_only";
END $$;
