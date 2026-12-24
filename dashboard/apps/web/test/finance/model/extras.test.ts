/**
 * Finance's second round of pure models: subscription charges per period,
 * exceptions to a recurring schedule, the wishlist, risk capital, the
 * calculators, chart periods, the calendar feed and the PDF report.
 */

import { describe, expect, it } from "vitest";
import { wishState } from "@polaris-app/finance/src/model/wishlist";
import { ventureSummary } from "@polaris-app/finance/src/model/risk";
import { applyExceptions } from "@polaris-app/finance/src/model/exceptions";
import { buildIcs, foldLine, icsText } from "@polaris-app/finance/src/model/ics";
import { buildPdf, pdfString, winAnsi } from "@polaris-app/finance/src/model/pdf";
import { periodBounds, periodKey, recentPeriods } from "@polaris-app/finance/src/model/periods";
import { loanCost, monthsToTarget, savingsGrowth } from "@polaris-app/finance/src/model/calculators";
import { chargePeriod, matchCharges, periodStartFor, periodStatuses, type ChargeMovement, type ChargeSubscription } from "@polaris-app/finance/src/model/charges";

const netflix: ChargeSubscription = { id: "s1", name: "Netflix", currency: "EUR", cycle: "monthly", anchor: "2026-01-31", startDate: "2026-01-31", endDate: null, contactId: null, conceptKey: "", expectedCents: [1299] };
const charge = (id: string, date: string, amountCents = 1299, concept = "NETFLIX.COM AMSTERDAM"): ChargeMovement => ({ id, date, type: "expense", amountCents, currency: "EUR", concept, conceptKey: "", contactId: null });

describe("subscription charges", () => {
    it("places a day in the period that started on the last billing day, a 31st clipped in short months", () => {
        expect(periodStartFor("2026-01-31", "monthly", "2026-03-15")).toBe("2026-02-28");
        expect(periodStartFor("2026-01-31", "monthly", "2026-03-31")).toBe("2026-03-31");
        expect(periodStartFor("2026-01-05", "weekly", "2026-01-18")).toBe("2026-01-12");
    });

    it("counts a charge posted a couple of days early for the period it pays", () => {
        expect(chargePeriod("2026-01-31", "monthly", "2026-03-29")).toBe("2026-03-31");
        expect(chargePeriod("2026-01-31", "monthly", "2026-03-27")).toBe("2026-02-28");
    });

    it("links one charge per period, oldest first, and leaves a second charge in a paid period alone", () => {
        const links = matchCharges([netflix], [charge("m2", "2026-03-01"), charge("m1", "2026-02-28"), charge("m3", "2026-03-31", 1399)], []);
        expect(links).toEqual([
            { subscriptionId: "s1", movementId: "m1", periodStart: "2026-02-28" },
            { subscriptionId: "s1", movementId: "m3", periodStart: "2026-03-31" }
        ]);
    });

    it("ignores another payee, another currency, income and a far-off amount", () => {
        const links = matchCharges([netflix], [charge("a", "2026-02-28", 1299, "SPOTIFY"), { ...charge("b", "2026-02-28"), currency: "USD" }, { ...charge("c", "2026-02-28"), type: "income" }, charge("d", "2026-02-28", 4999)], []);
        expect(links).toEqual([]);
    });

    it("trusts a known payee with a price change, and links nothing when two subscriptions could own the charge", () => {
        const known = { ...netflix, contactId: "k1" };
        expect(matchCharges([known], [{ ...charge("m", "2026-02-28", 1999, "CARD 1234"), contactId: "k1" }], [])).toHaveLength(1);
        expect(matchCharges([netflix, { ...netflix, id: "s2" }], [charge("m", "2026-02-28")], [])).toEqual([]);
    });

    it("keeps what was already linked", () => {
        expect(matchCharges([netflix], [charge("m1", "2026-02-28")], [{ subscriptionId: "s1", movementId: "m1", periodStart: "2026-02-28" }])).toEqual([]);
    });

    it("lists the started periods newest first, paid or not, none before the start", () => {
        const statuses = periodStatuses(netflix, [{ periodStart: "2026-02-28", movementId: "m1" }], "2026-04-10", 6);
        expect(statuses.map((one) => [one.periodStart, one.paid])).toEqual([
            ["2026-03-31", false],
            ["2026-02-28", true],
            ["2026-01-31", false]
        ]);
    });
});

describe("recurring exceptions", () => {
    it("skips, moves within the window and changes an amount, keeping the sign", () => {
        const out = applyExceptions(["2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05"], -5000, [
            { occurrence: "2026-01-05", action: "skip", movedTo: null, amountCents: null },
            { occurrence: "2026-02-05", action: "move", movedTo: "2026-02-10", amountCents: null },
            { occurrence: "2026-03-05", action: "amount", movedTo: null, amountCents: 6500 },
            { occurrence: "2026-04-05", action: "move", movedTo: "2027-01-01", amountCents: null }
        ], "2026-01-01", "2026-12-31");
        expect(out.map((one) => [one.date, one.cents, one.exception])).toEqual([
            ["2026-02-10", -5000, "move"],
            ["2026-03-05", -6500, "amount"]
        ]);
    });
});

describe("wishlist", () => {
    it("knows the lowest, the latest, the target and the change since the first price", () => {
        const state = wishState(9000, [
            { cents: 10000, seenOn: "2026-01-01", store: "A" },
            { cents: 8500, seenOn: "2026-02-01", store: "B" },
            { cents: 8900, seenOn: "2026-03-01", store: "A" }
        ]);
        expect(state.latest?.cents).toBe(8900);
        expect(state.lowest?.store).toBe("B");
        expect(state.atTarget).toBe(true);
        expect(state.changeBps).toBe(-1100);
        expect(wishState(null, [])).toEqual({ latest: null, lowest: null, atTarget: false, changeBps: null });
    });
});

describe("risk capital", () => {
    it("values at the latest valuation, or at cost without one", () => {
        expect(ventureSummary([{ kind: "invest", amountCents: 10000, date: "2026-01-01" }, { kind: "return", amountCents: 2000, date: "2026-02-01" }])).toMatchObject({ valueCents: 8000, gainCents: 0, multiple: 1 });
        const valued = ventureSummary([
            { kind: "invest", amountCents: 10000, date: "2026-01-01" },
            { kind: "value", amountCents: 30000, date: "2026-03-01" },
            { kind: "value", amountCents: 25000, date: "2026-02-01" }
        ]);
        expect(valued).toMatchObject({ valueCents: 30000, valuedOn: "2026-03-01", gainCents: 20000, multiple: 3 });
        expect(ventureSummary([]).multiple).toBeNull();
    });
});

describe("calculators", () => {
    it("grows savings, finds the months to a target and prices a loan", () => {
        expect(savingsGrowth(0, 10000, 0, 12)).toEqual({ finalCents: 120000, contributedCents: 120000, interestCents: 0 });
        expect(savingsGrowth(100000, 0, 1200, 12).finalCents).toBe(112683);
        expect(monthsToTarget(0, 10000, 0, 100000)).toBe(10);
        expect(monthsToTarget(0, 0, 0, 100)).toBeNull();
        expect(loanCost(1200000, 0, 12)).toEqual({ paymentCents: 100000, totalCents: 1200000, interestCents: 0 });
        expect(loanCost(1000000, 500, 60)?.paymentCents).toBe(18872);
        expect(loanCost(0, 500, 60)).toBeNull();
    });
});

describe("chart periods", () => {
    it("keys and bounds months, quarters and years", () => {
        expect(periodKey("2026-11-15", "quarter")).toBe("2026-Q4");
        expect(periodBounds("2024-02")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
        expect(periodBounds("2026-Q4")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
        expect(periodBounds("2026")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
        expect(recentPeriods("2026-02-10", "month", 3)).toEqual(["2025-12", "2026-01", "2026-02"]);
        expect(recentPeriods("2026-02-10", "quarter", 2)).toEqual(["2025-Q4", "2026-Q1"]);
        expect(recentPeriods("2026-02-10", "year", 2)).toEqual(["2025", "2026"]);
    });
});

describe("calendar feed", () => {
    it("escapes text, folds long lines and writes all-day events in CRLF", () => {
        expect(icsText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
        const folded = foldLine(`SUMMARY:${"é".repeat(60)}`);
        for (const line of folded.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
        const ics = buildIcs("Finance", [{ uid: "sub-1-2026-03-31@finance", date: "2026-03-31", summary: "Netflix: -12,99 €" }], new Date("2026-03-01T10:00:00.000Z"));
        expect(ics).toContain("DTSTART;VALUE=DATE:20260331\r\nDTEND;VALUE=DATE:20260401\r\n");
        expect(ics).toContain("DTSTAMP:20260301T100000Z");
        expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
        expect(ics.split("\r\n").filter((line) => line === "BEGIN:VEVENT")).toHaveLength(1);
    });
});

describe("PDF report", () => {
    it("writes WinAnsi with the euro sign, escapes parentheses and replaces what it cannot print", () => {
        expect(winAnsi("€ñ✓")).toEqual([0x80, 0xf1, 0x3f]);
        expect(pdfString("(a) \\ €")).toBe("(\\(a\\) \\\\ \\200)");
    });

    it("builds a document whose cross-reference points at each object, breaking pages on its own", () => {
        const lines = Array.from({ length: 120 }, (_, index) => ({ text: `Line ${index}`, amount: "1.234,56 €" }));
        const bytes = buildPdf([{ text: "Report", size: 16, bold: true }, ...lines], { title: "Report", footer: (page, pages) => `${page} / ${pages}` });
        const text = new TextDecoder("latin1").decode(bytes);
        expect(text.startsWith("%PDF-1.4\n")).toBe(true);
        expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
        const count = Number(/\/Count (\d+)/.exec(text)?.[1]);
        expect(count).toBeGreaterThan(1);
        const xref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
        expect(text.slice(xref, xref + 4)).toBe("xref");
        const offsets = [...text.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]));
        offsets.forEach((offset, index) => expect(text.slice(offset).startsWith(`${index + 1} 0 obj`)).toBe(true));
        expect(text).toContain(`(${count} / ${count})`);
    });
});
