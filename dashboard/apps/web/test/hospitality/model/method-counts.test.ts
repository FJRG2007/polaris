/**
 * The close's per-method count: what each way to pay outside the drawer
 * should add up to (a card terminal's batch: payments with their tips, tabs
 * settled and gift cards sold that way, less refunds with their tips), and
 * the difference against what was counted, in exact cents. The drawer's
 * methods are the cash count's; tabs and gift cards spent bring no money.
 */

import { describe, expect, it } from "vitest";
import { methodCounts, methodTakings, readCounts } from "@polaris-app/hospitality/src/model/cash";

describe("hospitality per-method count at the close", () => {
    it("adds payments, tips, settlements and gift sales, less refunds and their tips, per method", () => {
        const expected = methodTakings({
            payments: [
                { method: "card", amount: 2350, tip: 150 },
                { method: "card", amount: 999, tip: 0 },
                { method: "cash", amount: 5000, tip: 0 },
                { method: "bizum", amount: 1200, tip: 0 },
                { method: "account", amount: 3000, tip: 0 },
                { method: "giftCard", amount: 1500, tip: 0 }
            ],
            settlements: [{ method: "card", amount: 4000 }],
            giftSales: [{ method: "bizum", amount: 2500 }],
            refunds: [{ method: "card", amount: 500, tip: 50 }]
        });
        expect(expected).toEqual([
            { method: "bizum", expected: 3700 },
            { method: "card", expected: 2350 + 150 + 999 + 4000 - 550 }
        ]);
    });

    it("leaves out a venue tender kept in the drawer", () => {
        const drawer = (m: string) => m === "cash" || m === "tender:v";
        expect(methodTakings({ payments: [{ method: "tender:v", amount: 800, tip: 0 }, { method: "tender:w", amount: 300, tip: 0 }], drawer })).toEqual([{ method: "tender:w", expected: 300 }]);
    });

    it("compares only what was counted, and shows a counted method nobody expected", () => {
        const rows = methodCounts([{ method: "card", expected: 6799 }, { method: "bizum", expected: 3700 }], { card: 6800, other: 200 });
        expect(rows).toEqual([
            { method: "card", expected: 6799, counted: 6800, difference: 1 },
            { method: "other", expected: 0, counted: 200, difference: 200 }
        ]);
    });

    it("reads stored counts total: only whole cents", () => {
        expect(readCounts({ card: 100, bizum: 1.5, other: "3" })).toEqual({ card: 100 });
        expect(readCounts(null)).toEqual({});
        expect(readCounts([1])).toEqual({});
    });
});
