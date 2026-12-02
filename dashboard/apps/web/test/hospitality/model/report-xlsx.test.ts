/**
 * The report to Excel and CSV: amounts exact to the cent (numbers in the
 * workbook, so a sum works there), every section on its own sheet, and no
 * name ever turned into a formula.
 */

import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { foldReport } from "@polaris-app/hospitality/src/model/report-shape";
import { resolveRange } from "@polaris-app/hospitality/src/model/report-ranges";
import { centsText, reportSheets, sheetsToCsv, sheetsToXlsx } from "@polaris-app/hospitality/src/model/report-xlsx";

const t = ((key: string) => key) as never;

const report = foldReport(
    {
        orders: [
            { dim: "total", key: null, name: null, orders: 2, sales: 1999, covers: 3 },
            { dim: "hour", key: "21", name: null, orders: 2, sales: 1999, covers: 3 }
        ],
        products: [{ productId: "p1", name: "=HYPERLINK(\"x\")", categoryId: null, category: null, quantity: 3, gross: 1999 }],
        adjustments: [],
        voids: [],
        methods: [{ method: "card", count: 2, amount: 1999, tips: 5 }],
        refunds: [{ kind: "refund", method: "cash", reason: "+cold", count: 1, amount: 50 }],
        walkouts: { count: 0, lost: 0 },
        remakes: { count: 0, quantity: 0 },
        previous: { orders: 0, sales: 0, covers: 0, refunded: 0 }
    },
    resolveRange({ preset: "custom", from: "2026-07-17", to: "2026-07-17" }, "Europe/Madrid", new Date("2026-08-01T00:00:00Z")),
    { id: "v", name: "Bar Sol", currency: "EUR" }
);

describe("the report as a file", () => {
    it("writes cents as exact decimals", () => {
        expect(centsText(1999)).toBe("19.99");
        expect(centsText(5)).toBe("0.05");
        expect(centsText(-50)).toBe("-0.50");
        expect(centsText(0)).toBe("0.00");
        expect(centsText(123_456_789)).toBe("1234567.89");
    });

    it("lays every section one under another in the CSV, a product name never a formula", () => {
        const csv = sheetsToCsv(reportSheets(report, t));
        expect(csv.startsWith("﻿")).toBe(true);
        expect(csv).toContain("reports.sections.products\r\n");
        expect(csv).toContain(`"'=HYPERLINK(""x"")",reports.none.category,3,19.99`);
        expect(csv).toContain("'+cold");
        expect(csv).toContain("reports.kpi.net,19.49");
        // Twelve sections, the channels and the tips shared at close.
        expect(csv.split("\r\n\r\n")).toHaveLength(14);
    });

    it("gives Excel one sheet per section, amounts as numbers and names as text", async () => {
        const bytes = await sheetsToXlsx(reportSheets(report, t), XLSX);
        const book = XLSX.read(bytes, { type: "array" });
        expect(book.SheetNames).toHaveLength(14);
        expect(new Set(book.SheetNames).size).toBe(14);
        const products = book.Sheets[book.SheetNames[3]!]!;
        expect(products.A2).toMatchObject({ t: "s", v: "=HYPERLINK(\"x\")" });
        expect(products.A2.f).toBeUndefined();
        expect(products.D2).toMatchObject({ t: "n", v: 19.99 });
        const hours = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[1]!]!, { header: 1 });
        expect(hours).toHaveLength(25);
    });
});
