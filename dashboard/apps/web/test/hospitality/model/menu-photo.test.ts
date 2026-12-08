/**
 * A printed menu read from photos: the reader's text becomes import rows.
 */

import { describe, expect, it } from "vitest";
import { groupsOf } from "@polaris-app/hospitality/src/model/catalog-import";
import { readMenuText } from "@polaris-app/hospitality/src/model/menu-photo";

const LABELS = { category: "Carta", size: "Tamaño", variant: "Variante" };

function names(text: string): string[] {
    return readMenuText(text, LABELS).rows.map((r) => r.name);
}

describe("reading a menu from photos", () => {
    it("reads sections, dotted leaders and every price format", () => {
        const read = readMenuText(
            [
                "ENTRANTES",
                "Croquetas caseras ........ 8,50 €",
                "Patatas bravas …… 6€",
                "Ensaladilla rusa 7.00€",
                "Pan con tomate 3 €",
                "Gilda 10,00€",
                "",
                "Postres:",
                "Tarta de queso 5,5"
            ].join("\n"),
            LABELS
        );
        expect(read.skipped).toEqual([]);
        expect(read.defaultTax).toBe(true);
        expect(read.rows).toMatchObject([
            { row: 2, category: "ENTRANTES", name: "Croquetas caseras", price: 850, options: [] },
            { row: 3, category: "ENTRANTES", name: "Patatas bravas", price: 600 },
            { row: 4, category: "ENTRANTES", name: "Ensaladilla rusa", price: 700 },
            { row: 5, category: "ENTRANTES", name: "Pan con tomate", price: 300 },
            { row: 6, category: "ENTRANTES", name: "Gilda", price: 1000 },
            { row: 9, category: "Postres", name: "Tarta de queso", price: 550 }
        ]);
    });

    it("puts products listed before any heading in the default category", () => {
        expect(readMenuText("Café solo 1,30\nCafé con leche 1,60", LABELS).rows).toMatchObject([
            { category: "Carta", name: "Café solo", price: 130 },
            { category: "Carta", name: "Café con leche", price: 160 }
        ]);
    });

    it("reads sizes named in parentheses: the cheapest is the price, the other adds the difference", () => {
        const [row] = readMenuText("RACIONES\nCalamares (media / entera) 6 / 10", LABELS).rows;
        expect(row).toMatchObject({ category: "RACIONES", name: "Calamares", price: 600 });
        expect(row?.options).toEqual([
            { group: "Tamaño", name: "media", price: 0, pick: "one" },
            { group: "Tamaño", name: "entera", price: 400, pick: "one" }
        ]);
    });

    it("names sizes from a column heading for the lines under it", () => {
        const read = readMenuText("TAPAS  Tapa  Ración\nTortilla 2,50 9\nBoquerones 3 / 11", LABELS);
        expect(read.rows).toMatchObject([
            { category: "TAPAS", name: "Tortilla", price: 250, options: [{ name: "Tapa", price: 0 }, { name: "Ración", price: 650 }] },
            { category: "TAPAS", name: "Boquerones", price: 300, options: [{ name: "Tapa", price: 0 }, { name: "Ración", price: 800 }] }
        ]);
    });

    it("numbers sizes the menu does not name", () => {
        const [row] = readMenuText("Paella 12 / 22", LABELS).rows;
        expect(row?.options.map((o) => o.name)).toEqual(["Tamaño 1", "Tamaño 2"]);
    });

    it("shares the price with variants in parentheses", () => {
        const [row] = readMenuText("BEBIDAS\nZumo natural (naranja o pomelo) 3,20", LABELS).rows;
        expect(row).toMatchObject({ name: "Zumo natural", price: 320 });
        expect(row?.options).toEqual([
            { group: "Variante", name: "naranja", price: 0, pick: "one" },
            { group: "Variante", name: "pomelo", price: 0, pick: "one" }
        ]);
    });

    it("keeps a parenthesis that is a description in the name", () => {
        expect(names("Croquetas (6 uds) 8")).toEqual(["Croquetas (6 uds)"]);
    });

    it("reads variants listed under a product, sharing its price unless they print their own", () => {
        const [row, next] = readMenuText(
            "BOCADILLOS\nBocadillo 4,50\n- Jamón\n- Queso\n- Lomo con queso 5,50\nPepito de ternera 6",
            LABELS
        ).rows;
        expect(row).toMatchObject({ name: "Bocadillo", price: 450 });
        expect(row?.options).toEqual([
            { group: "Variante", name: "Jamón", price: 0, pick: "one" },
            { group: "Variante", name: "Queso", price: 0, pick: "one" },
            { group: "Variante", name: "Lomo con queso", price: 100, pick: "one" }
        ]);
        expect(next).toMatchObject({ name: "Pepito de ternera", price: 600, options: [] });
    });

    it("reads a list of products with dashes as products, not variants", () => {
        expect(names("CERVEZAS\n- Caña 2\n- Tercio 3\n- Jarra 4,50")).toEqual(["Caña", "Tercio", "Jarra"]);
    });

    it("takes a price on the next line as the price of the line before", () => {
        expect(readMenuText("POSTRES\nTarta de queso\n5,50\nFlan casero\n4 €", LABELS).rows).toMatchObject([
            { row: 2, name: "Tarta de queso", price: 550 },
            { row: 4, name: "Flan casero", price: 400 }
        ]);
    });

    it("keeps a lower-case line under a product as its description", () => {
        const [row] = readMenuText("ENSALADAS\nEnsalada de la casa 9\nlechuga, tomate, cebolla y atún", LABELS).rows;
        expect(row).toMatchObject({ name: "Ensalada de la casa", price: 900, description: "lechuga, tomate, cebolla y atún" });
    });

    it("skips products with no price, saying why", () => {
        const read = readMenuText(
            "MARISCOS\nCigalas 18\nPulpo a la gallega S/M\nBogavante según mercado\nPercebes\nGambas 14",
            LABELS
        );
        expect(read.rows.map((r) => r.name)).toEqual(["Cigalas", "Gambas"]);
        expect(read.skipped).toEqual([
            { row: 3, reason: "price" },
            { row: 4, reason: "price" },
            { row: 5, reason: "price" }
        ]);
    });

    it("skips a product printed twice in the same section", () => {
        const read = readMenuText("BEBIDAS\nAgua 1,50\nRefresco 2,20\nAgua 1,50", LABELS);
        expect(read.rows.map((r) => r.name)).toEqual(["Agua", "Refresco"]);
        expect(read.skipped).toEqual([{ row: 4, reason: "repeated" }]);
    });

    it("joins the photos of one menu: a blank line between them opens a section", () => {
        const read = readMenuText("ENTRANTES\nCroquetas 8\n\nCARNES\nSecreto ibérico 16", LABELS);
        expect(read.rows).toMatchObject([
            { category: "ENTRANTES", name: "Croquetas" },
            { category: "CARNES", name: "Secreto ibérico", price: 1600 }
        ]);
    });

    it("reads nothing from text with no products", () => {
        expect(readMenuText("", LABELS)).toEqual({ rows: [], skipped: [], ignored: [], defaultTax: false });
    });
});

describe("importing the choices", () => {
    it("makes sizes and variants a required group that takes one", () => {
        const [row] = readMenuText("Calamares (media / entera) 6 / 10", LABELS).rows;
        expect(groupsOf(row?.options ?? [])).toMatchObject([
            { name: "Tamaño", min: 1, max: 1, options: [{ name: "media", price: 0 }, { name: "entera", price: 400 }] }
        ]);
    });

    it("leaves spreadsheet extras optional", () => {
        const groups = groupsOf([
            { group: "Extras", name: "Queso", price: 100 },
            { group: "Extras", name: "Bacon", price: 150 }
        ]);
        expect(groups).toMatchObject([{ name: "Extras", min: 0, max: 2 }]);
    });
});
