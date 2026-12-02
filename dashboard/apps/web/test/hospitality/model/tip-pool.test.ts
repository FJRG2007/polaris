/**
 * Sharing the shift's tips: not pooled unless the venue says so (and then the
 * Z is what it always was), or pooled and split equally, by hours worked -
 * falling back to equal shares while clock-in has no hours for everybody - or
 * by points per role. Every split hands out the pool to the cent, the odd
 * cents to the largest remainders. The Z shows the split and the tips in cash
 * against those paid by card, on screen and on paper.
 */

import { describe, expect, it } from "vitest";
import * as pool from "@polaris-app/hospitality/src/model/tip-pool";
import { shiftReport, splitBasisKey } from "@polaris-app/hospitality/src/model/cash";
import { shiftTicket } from "@polaris-app/hospitality/src/model/order-tickets";

/** A small deterministic generator, so a failing case can be replayed. */
function lcg(seed: number) {
    let x = seed;
    return () => {
        x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
        return x / 2_147_483_648;
    };
}

const rule = (mode: pool.TipPoolMode, points: Partial<Record<pool.TipRole, number>> = {}): pool.TipPool => ({ mode, points: { ...pool.DEFAULT_ROLE_POINTS, ...points } });
const total = (shares: ReadonlyArray<{ amount: number }>) => shares.reduce((s, x) => s + x.amount, 0);

describe("largest remainder rounding", () => {
    it("hands out every cent, the odd ones to the largest remainders, then in order", () => {
        expect(pool.largestRemainder(100, [1, 1, 1])).toEqual([34, 33, 33]);
        // 1000 by 2:1:1 -> 500, 250, 250 exactly; 1001 -> the cent to the first largest remainder.
        expect(pool.largestRemainder(1001, [2, 1, 1])).toEqual([501, 250, 250]);
        // 10 by 0.5:1:1 in hundredths (50:100:100): 2, 4, 4 exactly.
        expect(pool.largestRemainder(10, [50, 100, 100])).toEqual([2, 4, 4]);
        // 7 by 1:1:1:1 -> 1.75 each: three take the extra cent.
        expect(pool.largestRemainder(7, [1, 1, 1, 1])).toEqual([2, 2, 2, 1]);
        expect(pool.largestRemainder(0, [1, 2])).toEqual([0, 0]);
    });

    it("always sums exactly, whatever the weights", () => {
        const next = lcg(11);
        for (let run = 0; run < 2000; run++) {
            const amount = Math.floor(next() * 250_000);
            const weights = Array.from({ length: 1 + Math.floor(next() * 9) }, () => Math.floor(next() * 1000));
            const parts = pool.largestRemainder(amount, weights);
            if (weights.some((w) => w > 0)) expect(parts.reduce((a, b) => a + b, 0)).toBe(amount);
            for (const [i, part] of parts.entries()) {
                expect(Number.isInteger(part) && part >= 0).toBe(true);
                // Never more than a cent away from the exact share.
                const sum = weights.reduce((a, b) => a + b, 0);
                if (sum > 0) expect(Math.abs(part - (amount * weights[i]!) / sum)).toBeLessThan(1);
            }
        }
    });
});

describe("splitting the pool", () => {
    const crew = [
        { name: "Luis", role: "bar" },
        { name: "Ana", role: "waiter" },
        { name: "Eva", role: "kitchen" }
    ];

    it("shares equally, in name order, to the cent", () => {
        expect(pool.splitPool(1000, crew, rule("equal"))).toEqual({
            basis: "equal",
            fellBack: false,
            shares: [{ name: "Ana", amount: 334 }, { name: "Eva", amount: 333 }, { name: "Luis", amount: 333 }]
        });
    });

    it("shares by points per role: kitchen at half takes half a waiter's share", () => {
        const split = pool.splitPool(1000, crew, rule("points"));
        expect(split.basis).toBe("points");
        expect(split.shares).toEqual([{ name: "Ana", amount: 400 }, { name: "Eva", amount: 200 }, { name: "Luis", amount: 400 }]);
        // A role at 0 takes nothing and is not listed; the rest still adds up.
        const noKitchen = pool.splitPool(1001, crew, rule("points", { kitchen: 0 }));
        expect(noKitchen.shares).toEqual([{ name: "Ana", amount: 501 }, { name: "Luis", amount: 500 }]);
        // Every role at 0: nobody would take anything, so it is shared equally instead.
        expect(pool.splitPool(90, crew, rule("points", { waiter: 0, bar: 0, kitchen: 0 }))).toMatchObject({ basis: "equal", fellBack: true });
    });

    it("shares by hours when everybody clocked in, else falls back to equal shares", () => {
        const clocked = crew.map((p, i) => ({ ...p, minutes: [480, 240, 240][i] }));
        expect(pool.splitPool(1000, clocked, rule("hours"))).toEqual({
            basis: "hours",
            fellBack: false,
            shares: [{ name: "Ana", amount: 250 }, { name: "Eva", amount: 250 }, { name: "Luis", amount: 500 }]
        });
        const one = clocked.map((p) => (p.name === "Eva" ? { ...p, minutes: null } : p));
        expect(pool.splitPool(1000, one, rule("hours"))).toMatchObject({ basis: "equal", fellBack: true });
        expect(total(pool.splitPool(1000, one, rule("hours")).shares)).toBe(1000);
    });

    it("counts a person once, and a role nobody knows as a waiter", () => {
        const split = pool.splitPool(300, [{ name: "Ana" }, { name: " ana " }, { name: "Paco", role: "sommelier" }, { name: "" }], rule("points"));
        expect(split.shares).toEqual([{ name: "Ana", amount: 150 }, { name: "Paco", amount: 150 }]);
    });

    it("always adds up to the pool exactly, whatever the rule and the crew", () => {
        const next = lcg(3);
        const roles = [...pool.TIP_ROLES, "other"];
        for (let run = 0; run < 1000; run++) {
            const amount = Math.floor(next() * 100_000);
            const people = Array.from({ length: 1 + Math.floor(next() * 8) }, (_, i) => ({
                name: `P${i}`,
                role: roles[Math.floor(next() * roles.length)]!,
                minutes: next() < 0.3 ? undefined : 1 + Math.floor(next() * 600)
            }));
            const mode = (["equal", "hours", "points"] as const)[run % 3]!;
            const split = pool.splitPool(amount, people, rule(mode, { kitchen: Math.round(next() * 300) / 100 }));
            if (amount > 0) expect(total(split.shares)).toBe(amount);
        }
    });

    it("has no shares with nothing to share or nobody to share it", () => {
        expect(pool.splitPool(0, crew, rule("equal")).shares).toEqual([]);
        expect(pool.splitPool(500, [], rule("equal")).shares).toEqual([]);
    });
});

describe("the venue's setting", () => {
    it("is not pooled, with the default points, until a manager picks a rule", () => {
        expect(pool.readTipPool(null)).toEqual(pool.DEFAULT_TIP_POOL);
        expect(pool.readTipPool("rubbish")).toEqual(pool.DEFAULT_TIP_POOL);
        expect(pool.readTipPool({ mode: "points", points: { kitchen: 0.5, bar: 1.25 } })).toEqual({ mode: "points", points: { ...pool.DEFAULT_ROLE_POINTS, kitchen: 0.5, bar: 1.25 } });
        expect(pool.readTipPool({ mode: "points", points: { kitchen: 99 } })).toEqual(pool.DEFAULT_TIP_POOL);
        expect(pool.DEFAULT_ROLE_POINTS).toMatchObject({ waiter: 1, bar: 1, kitchen: 0.5 });
    });

    it("reads points as typed, with a comma or a dot", () => {
        expect(pool.typedPoints("0,5")).toBe(0.5);
        expect(pool.typedPoints("1")).toBe(1);
        expect(pool.typedPoints("10")).toBe(10);
        for (const bad of ["", "-1", "11", "0.555", "a"]) expect(pool.typedPoints(bad)).toBeNull();
    });

    it("tells tips in cash from tips paid every other way", () => {
        expect(pool.cashAndCard([{ method: "cash", tip: 200 }, { method: "card", tip: 300 }, { method: "bizum", tip: 50 }])).toEqual({ cash: 200, card: 350 });
    });
});

describe("the pool on the Z", () => {
    const payments = [
        { method: "cash", amount: 2000, tip: 300, staff: "Ana" },
        { method: "card", amount: 4000, tip: 701, staff: "Luis" },
        { method: "card", amount: 1000, tip: 0, staff: "Ana" }
    ];
    const base = { float: 0, orders: [], moves: [], payments };

    it("without a pool is exactly the Z it always was", () => {
        const before = shiftReport(base);
        const none = shiftReport({ ...base, pool: { rule: rule("none"), members: [{ name: "Eva", role: "kitchen" }] } });
        expect(none).toEqual(before);
        expect(before.tipSplit).toMatchObject({ rule: "none", mode: "equal", amount: 1001, shares: [{ name: "Ana", amount: 501 }, { name: "Luis", amount: 500 }] });
        expect(before.tipsBy.map((x) => [x.name, x.amount])).toEqual([["Luis", 701], ["Ana", 300]]);
    });

    it("pools the shift's tips among everybody who worked it, by points", () => {
        const report = shiftReport({ ...base, pool: { rule: rule("points"), members: [{ name: "Ana", role: "waiter" }, { name: "Luis", role: "bar" }, { name: "Eva", role: "kitchen" }] } });
        expect(report.tipSplit).toMatchObject({ rule: "points", mode: "points", fellBack: false, amount: 1001 });
        expect(report.tipSplit.shares).toEqual([{ name: "Ana", amount: 401 }, { name: "Eva", amount: 200 }, { name: "Luis", amount: 400 }]);
        expect(total(report.tipSplit.shares)).toBe(report.tipSplit.amount);
        // Per-person attribution is still listed beside it.
        expect(total(report.tipsBy)).toBe(1001);
        expect([report.tipsCash, report.tipsCard]).toEqual([300, 701]);
    });

    it("shares what is left after tips given back, and the named people when nobody has a profile", () => {
        const report = shiftReport({ ...base, refunds: [{ method: "card", amount: 0, tip: 101 }], pool: { rule: rule("equal"), members: [] } });
        expect(report.tipSplit.amount).toBe(900);
        expect(report.tipSplit.shares).toEqual([{ name: "Ana", amount: 450 }, { name: "Luis", amount: 450 }]);
    });

    it("says how it was shared, and when it fell back", () => {
        expect(splitBasisKey({ mode: "points" })).toBe("till.tipSplitPoints");
        expect(splitBasisKey({ mode: "hours" })).toBe("till.tipSplitHours");
        expect(splitBasisKey({ mode: "equal", fellBack: true })).toBe("till.tipSplitFellBack");
        expect(splitBasisKey({ mode: "equal" })).toBe("till.tipSplitEqual");
    });

    it("prints the split and the cash and card tips on the Z", () => {
        const report = shiftReport({ ...base, pool: { rule: rule("points"), members: [{ name: "Ana", role: "waiter" }, { name: "Eva", role: "kitchen" }] } });
        const paper = shiftTicket({
            venue: { name: "Bar Sol", businessName: "", taxId: "", address: "", currency: "EUR", footer: "" } as never,
            locale: "es-ES",
            report,
            shift: { zNumber: 4, openedAt: new Date("2026-11-29T09:00:00Z"), closedAt: new Date("2026-11-29T23:00:00Z"), openedByName: "Ana", closedByName: "Lola", counted: 0, expected: 0 },
            carried: { count: 0, due: 0 },
            copy: false,
            say: (key, values) => (values?.count !== undefined ? `${key}:${values.count}` : key)
        });
        const rows = paper.rows ?? [];
        expect(rows).toContainEqual(expect.objectContaining({ label: "till.tipsCash", amount: 300 }));
        expect(rows).toContainEqual(expect.objectContaining({ label: "till.tipsCard", amount: 701 }));
        expect(rows).toContainEqual(expect.objectContaining({ label: "till.tipSplit:2 - till.tipSplitPoints", amount: 1001 }));
        expect(rows).toContainEqual(expect.objectContaining({ label: "- Ana", amount: 667 }));
        expect(rows).toContainEqual(expect.objectContaining({ label: "- Eva", amount: 334 }));
    });
});
