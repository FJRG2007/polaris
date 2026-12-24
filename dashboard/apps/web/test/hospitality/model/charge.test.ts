/**
 * The pay screen's Charge button (model/charge): the change from what was
 * tendered, the short amount, cash rounding, a tender that gives change, and a
 * mixed payment sent as its cash part and the rest together - the payments it
 * plans are the ones the server's schema takes.
 */

import { describe, expect, it } from "vitest";
import { payInput } from "@polaris-app/hospitality/src/model/till-schemas";
import { MIXED, changeFor, chargeTotal, planCharge, type ChargeInput } from "@polaris-app/hospitality/src/model/charge";

const base: ChargeInput = { method: "cash", due: 1_950, cashDue: 1_950, tip: 0, tendered: null, givesChange: true };

/** The plan's payments as the server would get them, checked against its own schema. */
function serverTakes(payments: ReadonlyArray<{ method: string; amount: number; tip: number; tendered: number }>): boolean {
    return payInput.safeParse({
        orderId: "0190f1d2-0000-7000-8000-000000000001",
        payments: payments.map((p, i) => ({ ...p, id: `0190f1d2-0000-7000-8000-00000000001${i}` }))
    }).success;
}

describe("cash", () => {
    it("charges the exact amount when nothing was typed, with no change", () => {
        const plan = planCharge(base);
        expect(plan).toMatchObject({ ok: true, change: 0, total: 1_950 });
        if (plan.ok) {
            expect(plan.payments).toEqual([{ method: "cash", amount: 1_950, tip: 0, tendered: 1_950 }]);
            expect(serverTakes(plan.payments)).toBe(true);
        }
    });

    it("gives the change from what was tendered", () => {
        const plan = planCharge({ ...base, tendered: 5_000 });
        expect(plan).toMatchObject({ ok: true, change: 3_050 });
        if (plan.ok) expect(plan.payments[0]).toEqual({ method: "cash", amount: 1_950, tip: 0, tendered: 5_000 });
    });

    it("refuses less than the total and says how much is missing", () => {
        expect(planCharge({ ...base, tendered: 1_000 })).toMatchObject({ ok: false, reason: "short", short: 950 });
    });

    it("charges the rounded cash amount and the tip on top", () => {
        const plan = planCharge({ ...base, due: 1_953, cashDue: 1_955, tip: 200, tendered: 2_500 });
        expect(plan).toMatchObject({ ok: true, total: 2_155, change: 345 });
        if (plan.ok) expect(plan.payments[0]).toMatchObject({ amount: 1_955, tip: 200, tendered: 2_500 });
    });

    it("has nothing to charge when nothing is due", () => {
        expect(planCharge({ ...base, due: 0, cashDue: 0 })).toMatchObject({ ok: false, reason: "nothing" });
    });
});

describe("card and other ways", () => {
    it("charges the exact amount and the tip, never a tendered amount", () => {
        const plan = planCharge({ ...base, method: "card", givesChange: false, tip: 150, tendered: 9_000 });
        expect(plan).toMatchObject({ ok: true, change: 0, total: 2_100 });
        if (plan.ok) {
            expect(plan.payments).toEqual([{ method: "card", amount: 1_950, tip: 150, tendered: 0 }]);
            expect(serverTakes(plan.payments)).toBe(true);
        }
    });

    it("does not round a card payment", () => {
        expect(chargeTotal({ method: "card", due: 1_953, cashDue: 1_955, tip: 0 })).toBe(1_953);
        expect(chargeTotal({ method: "cash", due: 1_953, cashDue: 1_955, tip: 0 })).toBe(1_955);
    });

    it("a venue tender that gives change takes what was handed over beyond the bill", () => {
        const plan = planCharge({ ...base, method: "tender:0190f1d2-0000-7000-8000-0000000000aa", tendered: 2_000 });
        expect(plan).toMatchObject({ ok: true, change: 50 });
        if (plan.ok) {
            expect(plan.payments[0]).toEqual({ method: "tender:0190f1d2-0000-7000-8000-0000000000aa", amount: 1_950, tip: 0, tendered: 2_000 });
            expect(serverTakes(plan.payments)).toBe(true);
        }
    });

    it("a tender that gives change with the exact amount typed hands over nothing extra", () => {
        const plan = planCharge({ ...base, method: "tender:0190f1d2-0000-7000-8000-0000000000aa", tendered: 1_950 });
        if (plan.ok) expect(plan.payments[0]!.tendered).toBe(0);
    });
});

describe("mixed payment", () => {
    const mixed: ChargeInput = { ...base, method: MIXED, cashPart: 1_000, restMethod: "card", tip: 100 };

    it("sends the cash part and the rest together, the tip on the rest", () => {
        const plan = planCharge(mixed);
        expect(plan).toMatchObject({ ok: true, change: 0, total: 2_050 });
        if (plan.ok) {
            expect(plan.payments).toEqual([
                { method: "cash", amount: 1_000, tip: 0, tendered: 1_000 },
                { method: "card", amount: 950, tip: 100, tendered: 0 }
            ]);
            expect(plan.payments.reduce((s, p) => s + p.amount, 0)).toBe(mixed.due);
            expect(serverTakes(plan.payments)).toBe(true);
        }
    });

    it("gives change on the cash part when more was handed over", () => {
        const plan = planCharge({ ...mixed, tendered: 2_000 });
        expect(plan).toMatchObject({ ok: true, change: 1_000 });
        if (plan.ok) expect(plan.payments[0]).toEqual({ method: "cash", amount: 1_000, tip: 0, tendered: 2_000 });
    });

    it("refuses a cash part of nothing, of all of it or more", () => {
        for (const cashPart of [null, 0, 1_950, 3_000])
            expect(planCharge({ ...mixed, cashPart })).toMatchObject({ ok: false, reason: "cashPart" });
    });

    it("refuses cash as the way the rest is paid", () => {
        expect(planCharge({ ...mixed, restMethod: "cash" })).toMatchObject({ ok: false, reason: "restMethod" });
        expect(planCharge({ ...mixed, restMethod: null })).toMatchObject({ ok: false, reason: "restMethod" });
    });

    it("never rounds", () => {
        const plan = planCharge({ ...mixed, due: 1_953, cashDue: 1_955, tip: 0 });
        if (plan.ok) expect(plan.payments.reduce((s, p) => s + p.amount, 0)).toBe(1_953);
    });
});

describe("changeFor", () => {
    it("is never negative and nothing when nothing was handed", () => {
        expect(changeFor(1_000, 500)).toBe(0);
        expect(changeFor(1_000, null)).toBe(0);
        expect(changeFor(1_000, 2_000)).toBe(1_000);
    });
});
