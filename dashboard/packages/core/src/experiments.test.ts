import { describe, expect, it } from "vitest";
import { compareVariants } from "./experiments.js";

const v = (variant: string, people: number, reached: number) => ({ variant, people, reached });

describe("comparing versions", () => {
    it("measures each one against the control it is told, or the first", () => {
        const [control, other] = compareVariants([v("b", 1000, 130), v("a", 1000, 100)]);
        expect(control).toMatchObject({ variant: "a", verdict: "control", lift: null });
        expect(other).toMatchObject({ variant: "b", rate: 0.13 });
        expect(other!.lift).toBeCloseTo(0.3);
        expect(compareVariants([v("a", 1, 0), v("b", 1, 0)], "b")[0]?.variant).toBe("b");
        expect(compareVariants([], "b")).toEqual([]);
    });

    it("agrees with the textbook test", () => {
        // 100/1000 against 130/1000: z = 2.1027, two sided p = 0.0355.
        const [, other] = compareVariants([v("a", 1000, 100), v("b", 1000, 130)]);
        expect(other!.confidence).toBeCloseTo(0.9645, 3);
        expect(other!.verdict).toBe("better");
        expect(compareVariants([v("a", 1000, 130), v("b", 1000, 100)])[1]!.verdict).toBe("worse");
        expect(compareVariants([v("a", 1000, 100), v("b", 1000, 100)])[1]).toMatchObject({
            verdict: "same",
            lift: 0
        });
    });

    it("asks more of each one when there are several", () => {
        const found = compareVariants([v("a", 1000, 100), v("b", 1000, 130), v("c", 1000, 101)]);
        expect(found.find((entry) => entry.variant === "b")!.verdict).toBe("same");
    });

    it("says nothing while there are too few people, or nobody reached it", () => {
        expect(compareVariants([v("a", 20, 1), v("b", 20, 15)])[1]).toMatchObject({
            verdict: "early",
            confidence: null
        });
        expect(compareVariants([v("a", 5000, 0), v("b", 5000, 40)])[1]).toMatchObject({
            verdict: "early",
            lift: null
        });
    });
});
