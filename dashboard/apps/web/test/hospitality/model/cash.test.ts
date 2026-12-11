/**
 * The till: what should be in the drawer and the shift report.
 */

import { describe, expect, it } from "vitest";
import { countDifference, countValue, expectedCash, shiftReport } from "@polaris-app/hospitality/src/model/cash";

describe("the drawer", () => {
    const payments = [
        { method: "cash", amount: 1730, tip: 70 },
        { method: "card", amount: 2500, tip: 0 },
        { method: "cash", amount: 500, tip: 0 }
    ];
    const moves = [
        { kind: "in", amount: 2000 },
        { kind: "out", amount: 1500 }
    ];

    it("is the float, the cash taken with its tips, and the moves", () => {
        expect(expectedCash(10_000, payments, moves)).toBe(12_800);
    });

    it("counts by pieces and says over or short", () => {
        expect(countValue({ "2000": 2, "500": 1, "50": 3 })).toBe(4650);
        expect(countDifference(12_700, 12_800)).toBe(-100);
    });

    it("reports a shift by method, tax and product", () => {
        const report = shiftReport({
            float: 10_000,
            payments,
            moves,
            orders: [
                {
                    status: "paid",
                    total: 2200,
                    discounts: 0,
                    covers: 2,
                    lines: [
                        { name: "Beer", quantity: 4, total: 1000, taxRateBp: 1000 },
                        { name: "Burger", quantity: 1, total: 1200, taxRateBp: 1000 }
                    ]
                },
                { status: "void", total: 0, discounts: 0, covers: 1, lines: [] }
            ]
        });
        expect(report.orders).toBe(1);
        expect(report.voided).toBe(1);
        expect(report.sales).toBe(2200);
        expect(report.tips).toBe(70);
        expect(report.byMethod).toEqual([
            { method: "cash", amount: 2230, count: 2 },
            { method: "card", amount: 2500, count: 1 }
        ]);
        expect(report.taxes).toEqual([{ rateBp: 1000, base: 2000, amount: 200 }]);
        expect(report.products[0]).toEqual({ name: "Burger", quantity: 1, total: 1200 });
        expect(report.expected).toBe(12_800);
    });
});

describe("cash drops and tips per person", () => {
    const payments = [
        { method: "cash", amount: 2000, tip: 200, staff: "Ana" },
        { method: "card", amount: 3000, tip: 300, staff: "Luis" },
        { method: "card", amount: 1000, tip: 150, staff: "Ana" },
        { method: "cash", amount: 500, tip: 50 },
        { method: "cash", amount: 800, tip: 0, staff: "Luis" }
    ];

    it("takes a drop out of the drawer without counting it as spent", () => {
        const moves = [{ kind: "drop", amount: 5000 }, { kind: "out", amount: 300 }];
        const report = shiftReport({ float: 10_000, orders: [], payments, moves });
        expect(report.expected).toBe(10_000 + 2200 + 550 + 800 - 5000 - 300);
        expect(report.drops).toEqual({ count: 1, amount: 5000 });
        expect(report.cashOut).toBe(300);
        expect(expectedCash(10_000, payments, moves)).toBe(report.expected);
    });

    it("adds each person's tips, largest first, with the unnamed apart", () => {
        const report = shiftReport({ float: 0, orders: [], payments, moves: [] });
        expect(report.tipsBy).toEqual([
            { name: "Ana", amount: 350, count: 2 },
            { name: "Luis", amount: 300, count: 1 },
            { name: "", amount: 50, count: 1 }
        ]);
        expect(report.tipsBy.reduce((s, x) => s + x.amount, 0)).toBe(report.tips);
    });
});
