/**
 * Splitting the bill into equal parts or by percentage: the parts always add
 * back up to the bill to the cent, percentages are exact to two decimals, and
 * editing one part leaves the last one holding the rest.
 */

import { describe, expect, it } from "vitest";
import * as split from "@polaris-app/hospitality/src/model/bill-split";

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

describe("hospitality bill split", () => {
    it("shares 100 % evenly, the first parts carrying the odd basis point", () => {
        expect(split.evenPercents(2)).toEqual([5000, 5000]);
        expect(split.evenPercents(3)).toEqual([3334, 3333, 3333]);
        expect(sum(split.evenPercents(7))).toBe(split.WHOLE);
    });

    it("keeps the part count between 2 and 20", () => {
        expect(split.clampParts(1)).toBe(2);
        expect(split.clampParts(99)).toBe(20);
        expect(split.clampParts(Number.NaN)).toBe(2);
        expect(split.evenPercents(0)).toHaveLength(2);
    });

    it("splits by percentage exactly to the cent", () => {
        expect(split.percentShares(10_000, [5000, 3000, 2000])).toEqual([5000, 3000, 2000]);
        expect(split.percentShares(1000, [3334, 3333, 3333])).toEqual([334, 333, 333]);
        expect(split.percentShares(1, [5000, 5000])).toEqual([1, 0]);
    });

    it("always adds back up to the bill, whatever the total and the shares", () => {
        for (const total of [0, 1, 99, 1001, 4_567, 123_457, 9_999_999]) {
            for (const parts of [2, 3, 6, 7, 13, 20]) {
                expect(sum(split.percentShares(total, split.evenPercents(parts)))).toBe(total);
                expect(sum(split.planShares({ ...split.newPlan(total, parts) }))).toBe(total);
            }
            expect(sum(split.percentShares(total, [1250, 3333, 5417]))).toBe(total);
        }
    });

    it("charges nothing while the percentages do not add up to 100 %", () => {
        expect(split.checkPercents([5000, 4000])).toBe("under");
        expect(split.checkPercents([6000, 5000])).toBe("over");
        expect(split.checkPercents([10_000, 0])).toBe("zero");
        expect(split.checkPercents([2500, 7500])).toBe("ok");
        expect(split.percentShares(1000, [5000, 4000])).toEqual([]);
        expect(split.percentLeft([5000, 4000])).toBe(1000);
        expect(split.percentLeft([6000, 5000])).toBe(-1000);
    });

    it("lets the last part take up the difference when another is edited", () => {
        expect(split.setPercent([5000, 5000], 0, 4000)).toEqual([4000, 6000]);
        expect(split.setPercent([3334, 3333, 3333], 1, 5000)).toEqual([3334, 5000, 1666]);
        // Past what is left: the last part goes to zero and the check says so.
        expect(split.setPercent([5000, 3000, 2000], 0, 9000)).toEqual([9000, 3000, 0]);
        // Editing the last part changes only that one.
        expect(split.setPercent([5000, 5000], 1, 3000)).toEqual([5000, 3000]);
        expect(split.setPercent([5000, 5000], 5, 3000)).toEqual([5000, 5000]);
    });

    it("reads a percentage as typed, with a comma or a point, and refuses the rest", () => {
        expect(split.parsePercent("25")).toBe(2500);
        expect(split.parsePercent("33,33")).toBe(3333);
        expect(split.parsePercent("12.5 %")).toBe(1250);
        expect(split.parsePercent(" 100 ")).toBe(10_000);
        expect(split.parsePercent("0")).toBe(0);
        for (const bad of ["", "abc", "100.01", "101", "1.234", "-5", "1e2"]) expect(split.parsePercent(bad)).toBeNull();
    });

    it("writes a percentage back the way an input shows it", () => {
        expect(split.percentText(5000)).toBe("50");
        expect(split.percentText(3333)).toBe("33.33");
        expect(split.percentText(1250)).toBe("12.5");
        expect(split.percentText(5)).toBe("0.05");
        for (const bp of [0, 1, 50, 999, 3333, 10_000]) expect(split.parsePercent(split.percentText(bp))).toBe(bp);
    });

    it("splits equal parts by the cent, not by rounded percentages", () => {
        const plan = split.newPlan(1_000_000, 3);
        expect(split.planShares(plan)).toEqual([333_334, 333_333, 333_333]);
        expect(split.planShares({ ...plan, mode: "percent" })).toEqual([333_400, 333_300, 333_300]);
    });

    it("never changes the parts of a split once one is paid", () => {
        const plan = { ...split.newPlan(900, 3), paid: [0] };
        expect(split.withParts(plan, 4)).toBe(plan);
        const fresh = split.withParts(split.newPlan(900, 3), 4);
        expect(fresh.parts).toBe(4);
        expect(fresh.percents).toEqual([2500, 2500, 2500, 2500]);
    });
});
