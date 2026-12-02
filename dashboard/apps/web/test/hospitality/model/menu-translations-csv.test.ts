/**
 * Menu translations in the spreadsheet: `name_fr` and `description_fr` after
 * the usual columns, written only for the languages the menu has, read back by
 * the plain reader, the reviewed import and through a workbook - and a file
 * with some languages leaves the others a product reads in alone.
 */

import * as xlsx from "xlsx";
import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, parseCsv, readCatalogCsv, writeCatalogCsv, type CsvProduct } from "@polaris-app/hospitality/src/model/catalog-csv";
import { csvToXlsx, xlsxToCsv } from "@polaris-app/hospitality/src/model/catalog-xlsx";
import * as imp from "@polaris-app/hospitality/src/model/catalog-import";

const BASE: CsvProduct = {
    category: "Tapas",
    name: "Pulpo",
    price: 1450,
    taxRateBp: 1000,
    allergens: ["molluscs"],
    sku: null,
    description: "A la gallega",
    available: true,
    station: null,
    imageUrl: null
};

describe("translations in the menu spreadsheet", () => {
    it("adds no column to a menu with no translations", () => {
        const csv = writeCatalogCsv([BASE]);
        expect(parseCsv(csv.slice(1))[0]).toEqual([...CSV_COLUMNS]);
    });

    it("writes a pair of columns per language the menu has, and reads them back", () => {
        const csv = writeCatalogCsv([
            { ...BASE, translations: { fr: { name: "Poulpe", description: "À la galicienne" } } },
            { ...BASE, name: "Bravas", sku: "B1", translations: { en: { name: "Spicy potatoes", description: "" } } }
        ]);
        expect(parseCsv(csv.slice(1))[0]?.slice(CSV_COLUMNS.length)).toEqual(["name_en", "description_en", "name_fr", "description_fr"]);
        const back = readCatalogCsv(csv);
        expect(back.products[0]?.translations).toEqual({ fr: { name: "Poulpe", description: "À la galicienne" } });
        expect(back.products[1]?.translations).toEqual({ en: { name: "Spicy potatoes", description: "" } });
    });

    it("survives a workbook round trip", async () => {
        const csv = writeCatalogCsv([{ ...BASE, translations: { de: { name: "Krake", description: "" } } }]);
        const back = await xlsxToCsv((await csvToXlsx(csv, "Menu", xlsx)).slice().buffer, xlsx);
        expect(readCatalogCsv(back).products[0]?.translations).toEqual({ de: { name: "Krake", description: "" } });
    });

    it("reads Spanish headers too, and a row with nothing translated carries none", () => {
        const read = readCatalogCsv("categoria;nombre;precio;nombre_it;descripcion_it\nTapas;Pulpo;14,50;Polpo;\nTapas;Pan;1;;\n");
        expect(read.products[0]?.translations).toEqual({ it: { name: "Polpo", description: "" } });
        expect(read.products[1]).not.toHaveProperty("translations");
    });

    it("reads them in the reviewed import without listing them as ignored", () => {
        const rows = parseCsv("Category,Name,Price,Name_FR,Description_FR,Stock\nTapas,Pulpo,14.50,Poulpe,Au paprika,3\n");
        const read = imp.readImportRows(rows, imp.guessMapping(rows[0] ?? [], "generic"), "generic");
        expect(read.rows[0]?.translations).toEqual({ fr: { name: "Poulpe", description: "Au paprika" } });
        expect(read.ignored).toEqual(["Stock"]);
    });

    it("updates a product only when the file brings a translation it does not have", () => {
        const menu = [{ id: "p1", categoryId: "c1", name: "Pulpo", sku: null, price: 1450, taxRateBp: 1000, allergens: [], description: "", available: true, station: null, imageUrl: null, modifiers: [], translations: { fr: { name: "Poulpe", description: "Au paprika" }, de: { name: "Krake", description: "" } } }];
        const categories = [{ id: "c1", name: "Tapas" }];
        const row = (translations?: imp.ImportRow["translations"]): imp.ImportRow => ({ row: 2, category: "Tapas", name: "Pulpo", price: 1450, taxRateBp: 1000, allergens: [], sku: null, description: "", available: true, station: null, imageUrl: null, options: [], ...(translations ? { translations } : {}) });
        expect(imp.planImport([row()], menu, categories)[0]?.status).toBe("unchanged");
        expect(imp.planImport([row({ fr: { name: "Poulpe", description: "" } })], menu, categories)[0]?.status).toBe("unchanged");
        expect(imp.planImport([row({ fr: { name: "Pieuvre", description: "" } })], menu, categories)[0]?.status).toBe("update");
        expect(imp.planImport([row({ it: { name: "Polpo", description: "" } })], menu, categories)[0]?.status).toBe("update");
    });
});
