/**
 * The loyalty arithmetic: points on whole euros of what was charged (never
 * the service charge or a fee), stamps per item of the chosen categories
 * (never a comped item or the free one), a redemption never worth more than
 * the check and never below the minimum or over the balance, and refunds
 * that take back exactly what was earned, however they are split.
 */

import { describe, expect, it } from "vitest";
import {
    DEFAULT_PROGRAM,
    cardCode,
    earningBase,
    favorites,
    maxRedeemable,
    phoneKey,
    pointsEarned,
    pointsValue,
    readCardCode,
    readProgram,
    redeemProblem,
    reversal,
    rewardLine,
    rewardValue,
    stampsEarned,
    unitOf,
    type LoyaltyProgram,
    type StampLine
} from "@polaris-app/hospitality/src/model/loyalty";

const COFFEE = "0196f1d2-0000-7000-8000-0000000000c1";
const FOOD = "0196f1d2-0000-7000-8000-0000000000c2";
const points: LoyaltyProgram = { ...DEFAULT_PROGRAM, kind: "points", pointsPerEuro: 1, centsPer100: 500, minRedeem: 100 };
const stampCard: LoyaltyProgram = { ...DEFAULT_PROGRAM, kind: "stamps", stampsForReward: 9, stampCategoryIds: [COFFEE] };

function line(id: string, categoryId: string | null, unitPrice: number, quantity = 1, extra: Partial<StampLine> = {}): StampLine {
    return { id, categoryId, unitPrice, quantity, taxRateBp: 1000, ...extra };
}

describe("loyalty program", () => {
    it("is off until a manager turns it on, and a stored row is read total", () => {
        expect(readProgram(null)).toEqual(DEFAULT_PROGRAM);
        expect(unitOf(readProgram(null))).toBeNull();
        expect(readProgram({ kind: "points", pointsPerEuro: 0, centsPer100: "x", stampCategoryIds: [COFFEE] })).toEqual({ ...DEFAULT_PROGRAM, kind: "points", stampCategoryIds: [COFFEE] });
        expect(readProgram({ kind: "nonsense" }).kind).toBe("off");
    });
});

describe("earning points", () => {
    it("earns on what was charged, never the service charge or a delivery fee", () => {
        expect(earningBase({ total: 5500, service: 500 })).toBe(5000);
        expect(earningBase({ total: 5500, service: 500 }, 300)).toBe(4700);
        expect(earningBase({ total: 100, service: 500 })).toBe(0);
    });

    it("counts whole euros only, rounding down", () => {
        expect(pointsEarned(1999, points)).toBe(19);
        expect(pointsEarned(2000, points)).toBe(20);
        expect(pointsEarned(99, points)).toBe(0);
        expect(pointsEarned(1999, { pointsPerEuro: 3 })).toBe(59);
        expect(pointsEarned(0, points)).toBe(0);
        expect(pointsEarned(-500, points)).toBe(0);
    });
});

describe("stamps", () => {
    it("stamps one per item of a chosen category, never a comped one", () => {
        const lines = [
            line("a", COFFEE, 150, 3),
            line("b", FOOD, 900, 2),
            line("c", COFFEE, 150, 1, { status: "void" }),
            line("d", COFFEE, 150, 1, { discount: { kind: "percent", value: 10_000, reason: "comp" } })
        ];
        expect(stampsEarned(lines, stampCard)).toBe(3);
        expect(stampsEarned(lines, { stampCategoryIds: [] })).toBe(5);
    });

    it("the item taken free earns no stamp of its own", () => {
        const lines = [line("a", COFFEE, 150, 3, { discount: { kind: "amount", value: 150, reason: "card" } })];
        expect(stampsEarned(lines, stampCard, "a")).toBe(2);
        expect(stampsEarned([line("a", COFFEE, 150, 1, { discount: { kind: "amount", value: 150, reason: "card" } })], stampCard, "a")).toBe(0);
    });

    it("the free item is the dearest stamping one with no discount of its own, one unit with its extras", () => {
        const lines = [
            line("a", COFFEE, 150, 2),
            line("b", COFFEE, 180, 1, { modifiers: [{ name: "oat", price: 40 }] }),
            line("c", COFFEE, 300, 1, { discount: { kind: "amount", value: 50, reason: "x" } }),
            line("d", FOOD, 900, 1)
        ];
        expect(rewardLine(lines, stampCard)?.id).toBe("b");
        expect(rewardValue(lines[1]!)).toBe(220);
        expect(rewardValue(lines[0]!)).toBe(150);
        expect(rewardLine([line("d", FOOD, 900)], stampCard)).toBeNull();
    });
});

describe("redeeming points", () => {
    it("is worth 100 points per step, rounded down", () => {
        expect(pointsValue(100, points)).toBe(500);
        expect(pointsValue(150, points)).toBe(750);
        expect(pointsValue(1, { centsPer100: 150 })).toBe(1);
        expect(pointsValue(0, points)).toBe(0);
    });

    it("never takes more than the balance or more than the check is worth", () => {
        expect(maxRedeemable(1000, 2000, points)).toBe(400);
        expect(maxRedeemable(250, 2000, points)).toBe(250);
        expect(maxRedeemable(250, 0, points)).toBe(0);
        expect(maxRedeemable(-20, 2000, points)).toBe(0);
        expect(pointsValue(maxRedeemable(1000, 1999, points), points)).toBeLessThanOrEqual(1999);
    });

    it("refuses below the minimum, over the balance, over the check, or with the program off", () => {
        expect(redeemProblem(100, 300, 2000, points)).toBeNull();
        expect(redeemProblem(99, 300, 2000, points)).toBe("loyalty.belowMinimum");
        expect(redeemProblem(301, 300, 9000, points)).toBe("loyalty.notEnough");
        expect(redeemProblem(300, 300, 1000, points)).toBe("loyalty.tooMuch");
        expect(redeemProblem(100, 300, 0, points)).toBe("loyalty.nothingToRedeem");
        expect(redeemProblem(100, 300, 2000, stampCard)).toBe("loyalty.off");
    });
});

describe("refunds take back what was earned", () => {
    it("in proportion, rounded up, and all of it once everything is back", () => {
        expect(reversal(25, 0, 1000, 2500)).toBe(10);
        expect(reversal(25, 0, 1001, 2500)).toBe(11);
        expect(reversal(25, 0, 2500, 2500)).toBe(25);
    });

    it("never more than earned however a refund is split", () => {
        let back = 0;
        let refunded = 0;
        for (const part of [333, 333, 334, 1500]) {
            refunded += part;
            back += reversal(25, back, refunded, 2500);
        }
        expect(back).toBe(25);
        expect(reversal(25, 25, 2500, 2500)).toBe(0);
        expect(reversal(0, 0, 2500, 2500)).toBe(0);
    });
});

describe("card codes and search", () => {
    it("are eight unambiguous characters, read back from whatever a scanner or a person types", () => {
        const code = cardCode(Array.from({ length: 16 }, (_, i) => i * 37));
        expect(code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
        expect(readCardCode(`${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`)).toBe(code);
        expect(readCardCode("O0I1L000")).toBeNull();
        expect(readCardCode("Ana")).toBeNull();
    });

    it("phones match by their digits, favorites by quantity", () => {
        expect(phoneKey("+34 600 12-34 56")).toBe("34600123456");
        expect(favorites([{ name: "Caña", quantity: 2 }, { name: "Tapa", quantity: 1 }, { name: "Caña", quantity: 3 }, { name: "Agua", quantity: 1 }])).toEqual(["Caña", "Agua", "Tapa"]);
    });
});
