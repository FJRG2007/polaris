/**
 * The sales report across venues: each venue counts its own business days in
 * its own zone - a bar in Madrid closing at 06:00 and a café in London whose
 * day ends at midnight - and the reports are added up only within a currency.
 * Euros and pounds are never summed. Waiters and tables stay with their venue;
 * products of the shared menu, hours, days and methods add up. The export has
 * a venue and a currency column on every sheet.
 */

import { describe, expect, it } from "vitest";
import { foldReport, type ReportRows } from "@polaris-app/hospitality/src/model/report-shape";
import { resolveRange } from "@polaris-app/hospitality/src/model/report-ranges";
import { allVenues, mergeReports } from "@polaris-app/hospitality/src/model/report-venues";
import { allVenuesSheets, sheetsToCsv } from "@polaris-app/hospitality/src/model/report-xlsx";

const t = ((key: string) => key) as never;

/** Friday night, 23:30 UTC: Saturday 01:30 in Madrid (still Friday's business day until 06:00), 00:30 Saturday in London. */
const NOW = new Date("2026-07-17T23:30:00Z");

function rows(over: Partial<Omit<ReportRows, "orders">> & { sales: number; orders: number }): ReportRows {
    const { sales: _sales, orders: _orders, ...rest } = over;
    return {
        orders: [{ dim: "total", key: null, name: null, orders: over.orders, sales: over.sales, covers: over.orders * 2 }],
        products: [],
        adjustments: [],
        voids: [],
        methods: [],
        refunds: [],
        walkouts: { count: 0, lost: 0 },
        remakes: { count: 0, quantity: 0 },
        previous: { orders: 1, sales: 1000, covers: 2, refunded: 0 },
        ...rest
    };
}

function venue(id: string, name: string, currency: string, zone: string, dayEndsAt: number, data: ReportRows) {
    return foldReport(data, resolveRange({ preset: "today" }, zone, NOW, dayEndsAt), { id, name, currency });
}

const madrid = venue("m", "Bar Sol", "EUR", "Europe/Madrid", 360, rows({
    orders: 3,
    sales: 6000,
    products: [
        { productId: "p1", name: "Caña", categoryId: "c1", category: "Bebidas", quantity: 10, gross: 2500 },
        { productId: "p2", name: "Bravas", categoryId: "c2", category: "Tapas", quantity: 4, gross: 3500 }
    ],
    methods: [{ method: "card", count: 2, amount: 5000, tips: 300 }, { method: "cash", count: 1, amount: 1000, tips: 100 }],
    tipShares: [{ name: "Ana", amount: 400, shifts: 1 }]
}));

const sevilla = venue("s", "Bar Luna", "EUR", "Europe/Madrid", 240, rows({
    orders: 1,
    sales: 1500,
    products: [{ productId: "p1", name: "Caña", categoryId: "c1", category: "Bebidas", quantity: 6, gross: 1500 }],
    methods: [{ method: "card", count: 1, amount: 1500, tips: 50 }]
}));

const london = venue("l", "The Crown", "GBP", "Europe/London", 0, rows({
    orders: 2,
    sales: 9000,
    products: [{ productId: "p1", name: "Caña", categoryId: "c1", category: "Bebidas", quantity: 9, gross: 9000 }],
    methods: [{ method: "card", count: 2, amount: 9000, tips: 0 }]
}));

describe("each venue keeps its own business day", () => {
    it("counts tonight's 01:30 in Madrid as Friday, while London's day has already turned", () => {
        expect(madrid.range.from).toBe("2026-07-17");
        expect(madrid.range.dayEndsAt).toBe(360);
        // Madrid's Friday runs 06:00 to 06:00 local: 04:00 to 04:00 UTC.
        expect(madrid.range.start).toBe("2026-07-17T04:00:00.000Z");
        expect(london.range.from).toBe("2026-07-18");
        expect(london.range.start).toBe("2026-07-17T23:00:00.000Z");
        expect(sevilla.range.start).toBe("2026-07-17T02:00:00.000Z");
    });

    it("spans the earliest first day to the latest last day when added up", () => {
        const merged = mergeReports([madrid, sevilla], "EUR");
        expect(merged.range.from).toBe("2026-07-17");
        expect(merged.range.start).toBe("2026-07-17T02:00:00.000Z");
        expect(merged.range.end).toBe("2026-07-18T04:00:00.000Z");
        expect(merged.range.partial).toBe(true);
        expect(merged.range.zone).toBe("Europe/Madrid");
    });
});

describe("adding venues up", () => {
    it("sums within one currency, to the cent, and works the averages out again", () => {
        const merged = mergeReports([madrid, sevilla], "EUR");
        expect(merged.venue.currency).toBe("EUR");
        expect(merged.totals).toMatchObject({ sales: 7500, orders: 4, covers: 8, averageCheck: 1875, perCover: 938, tips: 450, tipsCash: 100, tipsCard: 350 });
        expect(merged.previous).toMatchObject({ sales: 2000, orders: 2 });
        // The shared menu's caña sold at both venues is one product.
        expect(merged.products).toEqual([
            { productId: "p1", name: "Caña", categoryId: "c1", category: "Bebidas", quantity: 16, gross: 4000 },
            { productId: "p2", name: "Bravas", categoryId: "c2", category: "Tapas", quantity: 4, gross: 3500 }
        ]);
        expect(merged.categories.map((c) => [c.id, c.gross])).toEqual([["c1", 4000], ["c2", 3500]]);
        expect(merged.methods).toEqual([
            { method: "card", count: 3, amount: 6500, tips: 350 },
            { method: "cash", count: 1, amount: 1000, tips: 100 }
        ]);
        expect(merged.tipShares).toEqual([{ name: "Ana - Bar Sol", amount: 400, shifts: 1 }]);
    });

    it("never adds euros and pounds: one group per currency", () => {
        const all = allVenues([madrid, london, sevilla]);
        expect(all.mixed).toBe(true);
        expect(all.currencies.map((g) => [g.currency, g.venueIds, g.report.totals.sales])).toEqual([
            ["GBP", ["l"], 9000],
            ["EUR", ["m", "s"], 7500]
        ]);
        expect(all.venues.map((v) => [v.name, v.currency, v.from, v.sales])).toEqual([
            ["Bar Sol", "EUR", "2026-07-17", 6000],
            ["The Crown", "GBP", "2026-07-18", 9000],
            ["Bar Luna", "EUR", "2026-07-17", 1500]
        ]);
        expect(allVenues([madrid, sevilla]).mixed).toBe(false);
    });

    it("keeps waiters and tables with their venue", () => {
        const a = { ...madrid, waiters: [{ key: "Ana", name: "Ana", orders: 1, covers: 2, sales: 100 }], tables: [{ key: "t1", name: "Mesa 4", orders: 1, covers: 2, sales: 100 }] };
        const b = { ...sevilla, waiters: [{ key: "Ana", name: "Ana", orders: 2, covers: 2, sales: 300 }], tables: [{ key: "t2", name: "Mesa 4", orders: 2, covers: 2, sales: 300 }] };
        const merged = mergeReports([a, b], "EUR");
        expect(merged.waiters.map((w) => [w.name, w.venue, w.sales])).toEqual([["Ana", "Bar Luna", 300], ["Ana", "Bar Sol", 100]]);
        expect(merged.tables.map((w) => [w.name, w.venue])).toEqual([["Mesa 4", "Bar Luna"], ["Mesa 4", "Bar Sol"]]);
    });

    it("adds every hour and day of the venues, each on its own clock", () => {
        const merged = mergeReports([madrid, london], "EUR");
        expect(merged.hours).toHaveLength(24);
        expect(merged.days.map((d) => d.day)).toEqual(["2026-07-17", "2026-07-18"]);
    });
});

describe("the export across venues", () => {
    it("has the venues, the totals per currency, then every section with a venue column", () => {
        const sheets = allVenuesSheets(allVenues([madrid, london]), t);
        expect(sheets[0]!.name).toBe("reports.sections.venues");
        expect(sheets[0]!.rows.map((r) => [r[0], r[1]])).toEqual([["Bar Sol", "EUR"], ["The Crown", "GBP"]]);
        expect(sheets[1]!.name).toBe("reports.sections.totals");
        expect(sheets[1]!.header[0]).toBe("reports.cols.currency");
        const sales = sheets[1]!.rows.filter((r) => r[1] === "reports.kpi.sales");
        expect(sales).toEqual([["GBP", "reports.kpi.sales", { cents: 9000 }], ["EUR", "reports.kpi.sales", { cents: 6000 }]]);
        const products = sheets.find((s) => s.name === "reports.sections.products")!;
        expect(products.header.slice(0, 2)).toEqual(["reports.cols.venue", "reports.cols.currency"]);
        expect(products.rows.map((r) => [r[0], r[1], r[2]])).toEqual([
            ["Bar Sol", "EUR", "Bravas"],
            ["Bar Sol", "EUR", "Caña"],
            ["The Crown", "GBP", "Caña"]
        ]);
        const csv = sheetsToCsv(sheets);
        expect(csv).toContain("The Crown,GBP,Caña,Bebidas,9,90.00");
    });
});
