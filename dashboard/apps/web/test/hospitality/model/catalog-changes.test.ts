/**
 * Menu changes in bulk: duplicates are caught before they are written, a price
 * change shows exactly what it does and can be undone, and another till's
 * export is read into the menu without guessing silently.
 */

import { describe, expect, it } from "vitest";
import * as dup from "@polaris-app/hospitality/src/model/duplicates";
import * as bulk from "@polaris-app/hospitality/src/model/bulk-price";
import * as imp from "@polaris-app/hospitality/src/model/catalog-import";
import { parseCsv } from "@polaris-app/hospitality/src/model/catalog-csv";

const product = (id: string, categoryId: string, name: string, extra: Partial<imp.MenuProduct> = {}): imp.MenuProduct => ({
    id,
    categoryId,
    name,
    sku: null,
    price: 250,
    taxRateBp: 1000,
    allergens: [],
    description: "",
    available: true,
    station: null,
    imageUrl: null,
    modifiers: [],
    ...extra
});

describe("duplicates", () => {
    const menu = [
        product("p1", "drinks", "Coca-Cola", { sku: "CC-33" }),
        product("p2", "drinks", "Caña"),
        product("p3", "food", "Tarta de queso")
    ];

    it("finds the same code in any category and the same name once case, accents and punctuation are set aside", () => {
        expect(dup.findDuplicates({ categoryId: "food", name: "Something else", sku: " cc-33 " }, menu)).toMatchObject([{ product: { id: "p1" }, reason: "code" }]);
        expect(dup.findDuplicates({ categoryId: "drinks", name: "  CANA ", sku: null }, menu)).toMatchObject([{ product: { id: "p2" }, reason: "name" }]);
        expect(dup.findDuplicates({ categoryId: "drinks", name: "coca cola", sku: null }, menu)).toMatchObject([{ product: { id: "p1" }, reason: "name" }]);
    });

    it("offers a typo, a word order or the same name in another category as similar, and never the product itself", () => {
        expect(dup.findDuplicates({ categoryId: "food", name: "Tarta de quesos", sku: null }, menu)[0]).toMatchObject({ product: { id: "p3" }, reason: "similar" });
        expect(dup.findDuplicates({ categoryId: "drinks", name: "Cola Coca", sku: null }, menu)[0]).toMatchObject({ product: { id: "p1" }, reason: "similar", score: 1 });
        expect(dup.findDuplicates({ categoryId: "food", name: "Caña", sku: null }, menu)).toMatchObject([{ product: { id: "p2" }, reason: "similar" }]);
        expect(dup.findDuplicates({ id: "p2", categoryId: "drinks", name: "Caña", sku: null }, menu)).toEqual([]);
        expect(dup.findDuplicates({ categoryId: "drinks", name: "Agua", sku: null }, menu)).toEqual([]);
        expect(dup.findDuplicates({ categoryId: "drinks", name: "", sku: null }, menu)).toEqual([]);
    });

    it("puts a code first, then a name, then the closest similar", () => {
        const found = dup.findDuplicates({ categoryId: "drinks", name: "Caña", sku: "CC-33" }, menu);
        expect(found.map((d) => [d.product.id, d.reason])).toEqual([["p1", "code"], ["p2", "name"]]);
        expect(dup.sameProduct(found)?.id).toBe("p1");
        expect(dup.sameProduct(dup.findDuplicates({ categoryId: "food", name: "Caña", sku: null }, menu))).toBeNull();
    });
});

describe("bulk price changes", () => {
    it("rounds to every rule, to the nearest", () => {
        expect(bulk.roundPrice(347, "end9")).toBe(349);
        expect(bulk.roundPrice(343, "end9")).toBe(339);
        expect(bulk.roundPrice(1240, "end99")).toBe(1199);
        expect(bulk.roundPrice(1260, "end99")).toBe(1299);
        expect(bulk.roundPrice(40, "end99")).toBe(99);
        expect(bulk.roundPrice(262, "step5")).toBe(260);
        expect(bulk.roundPrice(263, "step5")).toBe(265);
        expect(bulk.roundPrice(275, "step50")).toBe(300);
        expect(bulk.roundPrice(249, "step100")).toBe(200);
        expect(bulk.roundPrice(0, "end9")).toBe(0);
        expect(bulk.roundPrice(-5, "none")).toBe(0);
    });

    it("raises and lowers by percent or amount, never below zero", () => {
        expect(bulk.applyBulkChange(250, { kind: "percent", value: 1000, rule: "none" })).toBe(275);
        expect(bulk.applyBulkChange(250, { kind: "percent", value: -1000, rule: "step5" })).toBe(225);
        expect(bulk.applyBulkChange(250, { kind: "amount", value: -50, rule: "none" })).toBe(200);
        expect(bulk.applyBulkChange(30, { kind: "amount", value: -50, rule: "none" })).toBe(0);
    });

    it("previews only what moves, in menu order, with the products taken out marked", () => {
        const menu = [
            { id: "a", categoryId: "drinks", name: "Cerveza tostada", sku: "B1", menuPrice: 300 },
            { id: "b", categoryId: "drinks", name: "Cerveza", sku: null, menuPrice: 250 },
            { id: "c", categoryId: "food", name: "Tortilla", sku: null, menuPrice: 500 },
            { id: "d", categoryId: "drinks", name: "Agua", sku: null, menuPrice: 100 }
        ];
        const change = { kind: "amount", value: 50, rule: "none" } as const;
        const rows = bulk.previewBulkChange(menu, { categoryIds: ["drinks"], search: "CERVÉZA", excluded: new Set(["b"]) }, change);
        expect(rows).toEqual([
            { id: "a", name: "Cerveza tostada", from: 300, to: 350, excluded: false },
            { id: "b", name: "Cerveza", from: 250, to: 300, excluded: true }
        ]);
        expect(bulk.previewBulkChange(menu, { search: "b1" }, change).map((r) => r.id)).toEqual(["a"]);
        expect(bulk.previewBulkChange(menu, {}, { kind: "amount", value: 0, rule: "none" })).toEqual([]);
    });

    it("undoes only the prices nobody has edited since", () => {
        const undo = bulk.planUndo(
            [
                { id: "a", from: 300, to: 350 },
                { id: "b", from: 250, to: 300 },
                { id: "gone", from: 100, to: 120 }
            ],
            new Map([
                ["a", 350],
                ["b", 320]
            ])
        );
        expect(undo.revert).toEqual([{ id: "a", from: 350, to: 300 }]);
        expect(undo.kept).toEqual(["b", "gone"]);
    });
});

describe("bulk edit of products picked on the menu (owner, 2026-12-07)", () => {
    const priced = (id: string, categoryId: string, name: string, menuPrice: number) => ({ id, categoryId, name, sku: null, menuPrice });
    const menu = [priced("cana", "drinks", "Caña", 250), priced("tinto", "drinks", "Tinto", 280), priced("bravas", "tapas", "Bravas", 550)];

    it("sets one price on every product picked, as typed, rounding nothing", () => {
        const change = { kind: "set" as const, value: 300, rule: "end99" as const };
        expect(bulk.previewBulkChange(menu, { productIds: new Set(["cana", "bravas"]) }, change)).toEqual([
            { id: "cana", name: "Caña", from: 250, to: 300, excluded: false },
            { id: "bravas", name: "Bravas", from: 550, to: 300, excluded: false }
        ]);
        expect(bulk.applyBulkChange(999, { kind: "set", value: 0, rule: "none" })).toBe(0);
    });

    it("covers only the picked products whatever else is filtered", () => {
        const up = { kind: "percent" as const, value: 1000, rule: "none" as const };
        expect(bulk.previewBulkChange(menu, { productIds: new Set(["tinto"]), categoryIds: ["drinks"] }, up).map((r) => r.id)).toEqual(["tinto"]);
        expect(bulk.previewBulkChange(menu, { productIds: new Set() }, up)).toEqual([]);
    });
});

describe("importing another till's menu", () => {
    const read = (csv: string, source: imp.ImportSource = "auto") => {
        const rows = parseCsv(csv);
        return imp.readImportRows(rows, imp.guessMapping(rows[0] ?? [], source), source);
    };

    it("reads a Square library: variations as products, tax from its Y/N column", () => {
        const csv = [
            "Token,Item Name,Variation Name,SKU,Description,Categories,Price,Tax - IVA (21%),Tax - IVA (10%)",
            "T1,Café,Regular,CAF-1,<p>Espresso</p>,Bebidas,\"1.50\",N,Y",
            "T2,Café,Grande,CAF-2,,Bebidas,2.00,N,Y",
            "T3,Camiseta,,TEE,,\"Tienda, Ropa\",15,Y,N"
        ].join("\n");
        expect(imp.detectSource(parseCsv(csv)[0]!)).toBe("square");
        const out = read(csv);
        expect(out.skipped).toEqual([]);
        expect(out.defaultTax).toBe(false);
        expect(out.rows).toMatchObject([
            { row: 2, category: "Bebidas", name: "Café", sku: "CAF-1", price: 150, taxRateBp: 1000, description: "Espresso" },
            { row: 3, category: "Bebidas", name: "Café Grande", sku: "CAF-2", price: 200, taxRateBp: 1000 },
            { row: 4, category: "Tienda", name: "Camiseta", price: 1500, taxRateBp: 2100 }
        ]);
        expect(out.ignored).toEqual(["Token"]);
    });

    it("keeps only Lightspeed rows of type Item and uses the 10 % default when no tax is given", () => {
        const out = read("SKU;Name;Type;Accounting group;Default price;Statistic group\n1;Burger;Item;Food;9,50;Mains/Grill\n2;Menu;Group;Food;0;Mains\n3;Fries;Sub-item;Food;0;Sides");
        expect(out.rows).toMatchObject([{ name: "Burger", category: "Mains", price: 950, taxRateBp: 1000, sku: "1" }]);
        expect(out.defaultTax).toBe(true);
        expect(out.skipped).toEqual([
            { row: 3, reason: "type" },
            { row: 4, reason: "type" }
        ]);
    });

    it("guesses a Spanish till export by its column names and gathers modifier rows into one product", () => {
        const csv = [
            "Familia;Artículo;PVP;% IVA;Código;Grupo de opciones;Opción;Suplemento",
            "Bocadillos;Lomo;4,50;10;L1;Pan;Normal;0",
            "Bocadillos;Lomo;4,50;10;L1;Pan;Sin gluten;0,80",
            "Bocadillos;;3;10;;;;",
            ";Huérfano;3;10;;;;",
            "Bocadillos;Queso;abc;10;;;;"
        ].join("\n");
        const out = read(csv, "numier");
        expect(out.rows).toHaveLength(1);
        expect(out.rows[0]).toMatchObject({ name: "Lomo", category: "Bocadillos", price: 450, taxRateBp: 1000, sku: "L1" });
        expect(out.rows[0]!.options).toEqual([
            { group: "Pan", name: "Normal", price: 0 },
            { group: "Pan", name: "Sin gluten", price: 80 }
        ]);
        expect(out.skipped).toEqual([
            { row: 4, reason: "name" },
            { row: 5, reason: "category" },
            { row: 6, reason: "price" }
        ]);
    });

    it("plans each row against the menu: new, update, unchanged, or under review", () => {
        const categories = [{ id: "c1", name: "Bebidas" }];
        const menu = [product("p1", "c1", "Caña", { sku: "B1", price: 250 }), product("p2", "c1", "Tinto de verano")];
        const out = read("Familia;Nombre;Precio;IVA;Código\nBebidas;Caña;2,50;10;B1\nbebidas;Caña grande;3;10;B1\nBebidas;Tinto de veranos;3;10;\nComida;Tortilla;5;10;");
        const plan = imp.planImport(out.rows, menu, categories);
        expect(plan.map((p) => [p.row.name, p.status, p.target?.id ?? null])).toEqual([
            ["Caña", "unchanged", "p1"],
            ["Caña grande", "update", "p1"],
            ["Tinto de veranos", "review", null],
            ["Tortilla", "create", null]
        ]);
        expect(plan[2]!.duplicates[0]).toMatchObject({ product: { id: "p2" }, reason: "similar" });
        expect(imp.categoryKey("Comida", categories)).toBe("new:comida");
        expect([...imp.repeatedCodes(out.rows)]).toEqual([3]);
    });

    it("offers an adjusted column match again for a file with the same headers", () => {
        expect(imp.mappingKey("square", ["Item Name", "Price"])).toBe(imp.mappingKey("square", ["item  name", "PRICE"]));
        expect(imp.mappingKey("square", ["Item Name", "Price"])).not.toBe(imp.mappingKey("toast", ["Item Name", "Price"]));
    });
});
