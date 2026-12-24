/**
 * Finance's billing cycles, what a subscription really costs under its
 * arrangements, and recurring movements found in the books.
 */

import { describe, expect, it } from "vitest";
import { cycleForGap, detectRecurring } from "@polaris-app/finance/src/model/recurring";
import { monthlyCents, nextOccurrence, occurrencesBetween, stepCycle } from "@polaris-app/finance/src/model/cycle";
import { computeSavings, effectiveMonthly, effectivePerCharge, paidForState, type ArrangementLike } from "@polaris-app/finance/src/model/subscriptions";

describe("billing cycles", () => {
    it("keeps the day of the month and clamps it to short months", () => {
        expect(stepCycle("2026-01-31", "monthly", 1)).toBe("2026-02-28");
        expect(stepCycle("2026-01-31", "monthly", 2)).toBe("2026-03-31");
        expect(stepCycle("2024-02-29", "yearly", 1)).toBe("2025-02-28");
        expect(stepCycle("2026-03-10", "biweekly", -1)).toBe("2026-02-24");
    });

    it("finds the next and the listed occurrences", () => {
        expect(nextOccurrence("2020-01-15", "monthly", "2026-12-02")).toBe("2026-12-15");
        expect(nextOccurrence("2026-12-20", "monthly", "2026-12-02")).toBe("2026-12-20");
        expect(occurrencesBetween("2026-01-31", "monthly", "2026-02-01", "2026-05-01")).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"]);
    });

    it("turns a charge into its monthly equivalent", () => {
        expect(monthlyCents(12000, "yearly")).toBe(1000);
        expect(monthlyCents(1000, "weekly")).toBe(4333);
    });
});

describe("effective cost", () => {
    const shared: ArrangementLike[] = [
        { fromDate: "2026-01-01", toDate: "2026-06-01", state: "free_trial", actualPriceCents: null, sharedPercent: null },
        { fromDate: "2026-06-01", toDate: null, state: "shared", actualPriceCents: null, sharedPercent: 100 }
    ];

    it("counts each state as it is paid", () => {
        expect(paidForState("shared", 1799, 50, null)).toBe(900);
        expect(paidForState("reduced_price", 1799, null, 999)).toBe(999);
        expect(paidForState("paused", 1799, null, null)).toBe(0);
        expect(effectivePerCharge(1799, shared, "2026-12-02")).toBe(0);
        expect(effectivePerCharge(1799, shared, "2026-03-01")).toBe(0);
        expect(effectivePerCharge(1799, [], "2026-03-01")).toBe(1799);
        expect(effectiveMonthly(12000, "yearly", [], "2026-03-01")).toBe(1000);
    });

    it("adds up what the arrangements saved, period by period", () => {
        expect(computeSavings({ startDate: "2026-01-01", today: "2026-12-02", cycle: "monthly", priceCents: 1000, arrangements: shared })).toEqual({
            periods: 12,
            nominalCents: 12000,
            paidCents: 0,
            savedCents: 12000
        });
    });
});

describe("recurring detection", () => {
    it("maps a gap to the nearest cycle within tolerance", () => {
        expect(cycleForGap(30)).toBe("monthly");
        expect(cycleForGap(7)).toBe("weekly");
        expect(cycleForGap(364)).toBe("yearly");
        expect(cycleForGap(45)).toBeNull();
    });

    it("finds a steady monthly charge and ignores noise, transfers and stopped series", () => {
        const months = ["2026-07-03", "2026-08-04", "2026-09-03", "2026-10-03", "2026-11-04"];
        const legs = [
            ...months.map((date, index) => ({ date, type: "expense" as const, amountCents: 1299, currency: "EUR", concept: `NETFLIX.COM ${8812 + index}` })),
            ...months.map((date) => ({ date, type: "transfer" as const, amountCents: 50000, currency: "EUR", concept: "Traspaso ahorro" })),
            { date: "2026-01-05", type: "expense" as const, amountCents: 900, currency: "EUR", concept: "GYM OLD" },
            { date: "2026-02-05", type: "expense" as const, amountCents: 900, currency: "EUR", concept: "GYM OLD" },
            { date: "2026-03-05", type: "expense" as const, amountCents: 900, currency: "EUR", concept: "GYM OLD" },
            { date: "2026-10-01", type: "expense" as const, amountCents: 4520, currency: "EUR", concept: "MERCADONA" },
            { date: "2026-10-09", type: "expense" as const, amountCents: 1210, currency: "EUR", concept: "MERCADONA" },
            { date: "2026-11-20", type: "expense" as const, amountCents: 8800, currency: "EUR", concept: "MERCADONA" }
        ];
        const found = detectRecurring(legs, "2026-12-02");
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({ type: "expense", cycle: "monthly", averageCents: 1299, occurrences: 5, lastDate: "2026-11-04", nextExpected: "2026-12-04", dayStart: 3, dayEnd: 4 });
        expect(found[0]!.confidence).toBeGreaterThan(0.7);
    });
});
