/** Files typed or exported elsewhere: their encoding, separators, bad cells and row numbers. */

import { describe, expect, it } from "vitest";
import { decodeSheet, parseCsv } from "@polaris-app/hospitality/src/model/catalog-csv";
import { guessMapping, readImportRows } from "@polaris-app/hospitality/src/model/catalog-import";
import { readPosSheets } from "@polaris-app/hospitality/src/model/pos-import/adapters";

const bytes = (...values: number[]) => new Uint8Array(values).buffer;

describe("a spreadsheet's bytes", () => {
    it("reads the Windows-1252 that Excel saves in Spain, accents kept", () => {
        expect(decodeSheet(bytes(0x43, 0x61, 0x66, 0xe9, 0x3b, 0x80))).toBe("Café;€");
    });

    it("reads UTF-8 and UTF-16", () => {
        expect(decodeSheet(new TextEncoder().encode("﻿Café").buffer as ArrayBuffer)).toBe("Café");
        expect(decodeSheet(bytes(0xff, 0xfe, 0x41, 0, 0xf1, 0))).toBe("Añ");
    });

    it("splits the tab-separated text Excel calls Unicode text", () => {
        expect(parseCsv("name\tprice\nTea\t1,50")).toEqual([["name", "price"], ["Tea", "1,50"]]);
    });
});

describe("rows that cannot be taken", () => {
    it("reports an option price it cannot read instead of adding the option for free", () => {
        const rows = [["category", "name", "price", "option", "option price"], ["Food", "Burger", "9", "Cheese", "1 euro"]];
        const read = readImportRows(rows, guessMapping(rows[0]!, "auto"), "auto");
        expect(read.rows[0]!.options).toEqual([]);
        expect(read.skipped).toEqual([{ row: 2, reason: "price" }]);
    });

    it("names a duplicate by its own row, after rows skipped above it", () => {
        const read = readPosSheets({ source: "numier", currency: "EUR", sheets: { products: "category,name,price,sku\nA,,1,x\nA,One,1,1\nA,Two,1,1" } });
        expect(read.issues).toEqual([
            { sheet: "products", row: 2, reason: "name" },
            { sheet: "products", row: 4, reason: "duplicate" }
        ]);
    });
});
