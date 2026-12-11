/**
 * The Z on paper. An empty venue's first shift (nothing sold, no tips, no
 * taxes) still prints a valid paper with the count on it; a venue whose name,
 * waiters and dishes are far longer than the paper is wide still fits the
 * printer contract (no row over its limit, never more rows than it takes);
 * and every amount on it is a whole number of cents.
 */

import { describe, expect, it } from "vitest";
import { shiftReport } from "@polaris-app/hospitality/src/model/cash";
import { shiftTicket, xTicket } from "@polaris-app/hospitality/src/model/order-tickets";
import { ticketDocumentSchema } from "@polaris-app/hospitality/src/model/print-contract";

const say = (key: string, values?: Record<string, string | number>) => `${key}${values ? ` ${JSON.stringify(values)}` : ""}`;
const venue = { name: "Bar Ana", businessName: "", taxId: "", address: "", currency: "EUR", footer: "" };
const shift = (counted: number, expected: number) => ({ zNumber: 1, openedAt: new Date("2026-11-29T09:00:00Z"), closedAt: new Date("2026-11-29T17:00:00Z"), openedByName: "Ana", closedByName: "Ana", counted, expected });

describe("hospitality Z paper", () => {
    it("an empty venue's first shift prints a valid Z with the count", () => {
        const report = shiftReport({ float: 0, orders: [], payments: [], moves: [] });
        const paper = ticketDocumentSchema.parse(shiftTicket({ venue, locale: "es-ES", report, shift: shift(0, 0), carried: { count: 0, due: 0 }, copy: false, say }));
        expect(paper.kind).toBe("report");
        expect(paper.rows.map((r) => r.label)).toEqual(expect.arrayContaining(["till.orders: 0", "till.sales", "till.expected", "till.counted", "till.over"]));
        expect(paper.rows.some((r) => r.label.startsWith("till.carried"))).toBe(false);
        expect(paper.header.some((h) => h.text === "till.zCopy")).toBe(false);
    });

    it("shows offers and the service charge on lines of their own, only when there were any", () => {
        const orders = [
            { status: "paid", total: 2200, discounts: 300, promotions: 200, service: 200, covers: 2, lines: [{ name: "Menu", quantity: 2, total: 2000, taxRateBp: 1000 }] },
            { status: "paid", total: 1000, discounts: 100, covers: 1, lines: [{ name: "Menu", quantity: 1, total: 1000, taxRateBp: 1000 }] },
            { status: "void", total: 0, discounts: 0, promotions: 500, service: 500, covers: 1, lines: [] }
        ];
        const report = shiftReport({ float: 0, orders, payments: [], moves: [] });
        expect(report.discounts).toBe(400);
        expect(report.promotions).toBe(200);
        expect(report.service).toBe(200);
        const paper = ticketDocumentSchema.parse(shiftTicket({ venue, locale: "es-ES", report, shift: shift(0, 0), carried: { count: 0, due: 0 }, copy: false, say }));
        const row = (label: string) => paper.rows.find((r) => r.label === label);
        expect(row("- till.offers")?.amount).toBe(200);
        expect(row("till.service")?.amount).toBe(200);
        const plain = shiftTicket({ venue, locale: "es-ES", report: shiftReport({ float: 0, orders: [orders[1]!], payments: [], moves: [] }), shift: shift(0, 0), carried: { count: 0, due: 0 }, copy: false, say });
        expect((plain.rows ?? []).some((r) => r.label === "- till.offers" || r.label === "till.service")).toBe(false);
    });

    it("names a shortfall, the open checks passed on, and a copy", () => {
        const report = shiftReport({ float: 10_000, orders: [], payments: [], moves: [] });
        const paper = ticketDocumentSchema.parse(shiftTicket({ venue, locale: "es-ES", report, shift: shift(9_950, 10_000), carried: { count: 2, due: 1200 }, copy: true, say }));
        expect(paper.rows).toEqual(expect.arrayContaining([expect.objectContaining({ label: "till.short", amount: 50 }), expect.objectContaining({ label: 'till.carried {"count":2}', amount: 1200 })]));
        expect(paper.header.some((h) => h.text === "till.zCopy")).toBe(true);
    });

    it("long names everywhere and a huge day still fit the printer contract, in whole cents", () => {
        const long = "Restaurante Asador de la Hermandad del Gran Poder ".repeat(12).slice(0, 499);
        const payments = Array.from({ length: 400 }, (_, i) => ({ method: i % 2 ? "card" : "cash", amount: 333 + i, tip: i % 3, rounding: 0, staff: `${long}${i % 40}` }));
        const orders = Array.from({ length: 400 }, (_, i) => ({ status: "paid", total: 333 + i, discounts: 0, covers: 2, lines: [{ name: `${long}${i}`, quantity: 1, total: 333 + i, taxRateBp: 1000 }] }));
        const report = shiftReport({ float: 5000, orders, payments, moves: [] });
        const paper = ticketDocumentSchema.parse(shiftTicket({ venue: { ...venue, name: long, address: `${long}\n${long}` }, locale: "es-ES", report, shift: { ...shift(1, 2), openedByName: long, closedByName: long }, carried: { count: 1, due: 1 }, copy: false, say }));
        expect(paper.rows.length).toBeLessThanOrEqual(200);
        for (const row of paper.rows) if (row.amount !== undefined) expect(Number.isInteger(row.amount)).toBe(true);
        expect(paper.rows.find((r) => r.label === "till.sales")?.amount).toBe(orders.reduce((s, o) => s + o.total, 0));
    });
});

describe("hospitality X paper", () => {
    const opened = { openedAt: new Date("2026-11-29T09:00:00Z"), openedByName: "Ana" };

    it("prints the shift so far with its title, when it was asked and the checks still open, closing nothing", () => {
        const report = shiftReport({ float: 10_000, orders: [], payments: [{ method: "cash", amount: 1500, tip: 0, rounding: 0, staff: "Ana" }], moves: [] });
        const paper = ticketDocumentSchema.parse(xTicket({ venue, locale: "es-ES", report, shift: opened, at: new Date("2026-11-29T13:00:00Z"), open: { count: 3, due: 4200 }, say }));
        expect(paper.kind).toBe("report");
        expect(paper.header.some((h) => h.text === "till.xTitle")).toBe(true);
        expect(paper.meta.map((m) => m.label)).toEqual(["till.zOpened", "till.xAt"]);
        expect(paper.rows).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'till.openNow {"count":3}', amount: 4200 })]));
    });

    it("keeps the count blind: no expected cash, no count and no difference on it", () => {
        const report = shiftReport({ float: 10_000, orders: [], payments: [], moves: [] });
        const paper = ticketDocumentSchema.parse(xTicket({ venue, locale: "es-ES", report, shift: opened, at: new Date(), open: { count: 0, due: 0 }, say }));
        const labels = paper.rows.map((r) => r.label);
        for (const hidden of ["till.expected", "till.counted", "till.short", "till.over"]) expect(labels).not.toContain(hidden);
        expect(labels.some((l) => l.startsWith("till.openNow"))).toBe(false);
    });

    it("shares the Z's rows: the same report gives the same lines before the count", () => {
        const report = shiftReport({ float: 0, orders: [{ status: "paid", total: 1000, discounts: 0, covers: 1, lines: [{ name: "Menu", quantity: 1, total: 1000, taxRateBp: 1000 }] }], payments: [{ method: "card", amount: 1000, tip: 100, rounding: 0, staff: "Ana" }], moves: [] });
        const z = shiftTicket({ venue, locale: "es-ES", report, shift: shift(0, 0), carried: { count: 0, due: 0 }, copy: false, say }).rows ?? [];
        const x = xTicket({ venue, locale: "es-ES", report, shift: opened, at: new Date(), open: { count: 0, due: 0 }, say }).rows ?? [];
        expect(z.slice(0, x.length)).toEqual(x);
    });
});
