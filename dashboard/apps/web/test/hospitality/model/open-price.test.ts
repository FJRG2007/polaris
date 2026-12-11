/**
 * The pure side of a product priced at sale and of a menu put in order: the
 * keypad's digits as a cash register reads them, the draft priced at the
 * amount typed, "same again" at the amount typed then, a guest never ordering
 * it, an older screen's save keeping the flag, and a list moved one step.
 */

import { describe, expect, it } from "vitest";
import { repeatRound } from "@polaris-app/hospitality/src/model/rounds";
import { productInput } from "@polaris-app/hospitality/src/model/schemas";
import { draftPrice } from "@polaris-app/hospitality/src/model/check-view";
import { selfOrderable } from "@polaris-app/hospitality/src/model/self-order";
import { moveItem, sameOrder } from "@polaris-app/hospitality/src/model/arrange";
import { centsOf, digitsOf, OPEN_PRICE_MAX, pressKey } from "@polaris-app/hospitality/src/model/open-price";

const type = (keys: string[]) => keys.reduce(pressKey, "");

describe("the open price keypad", () => {
    it("shifts each digit in from the right, as a register does", () => {
        expect(centsOf(type(["1", "2", "5", "0"]))).toBe(1250);
        expect(centsOf(type(["3", "00"]))).toBe(300);
        expect(centsOf(type(["0", "0", "7"]))).toBe(7);
        expect(centsOf("")).toBe(0);
    });

    it("erases the last digit and ignores anything else", () => {
        expect(type(["1", "2", "back"])).toBe("1");
        expect(type(["back"])).toBe("");
        expect(type(["1", "x", ".", "-"])).toBe("1");
    });

    it("never goes past the ceiling the server accepts", () => {
        const max = String(OPEN_PRICE_MAX);
        expect(type([...max])).toBe(max);
        expect(type([...max, "1"])).toBe(max);
    });

    it("starts from an amount typed before", () => {
        expect(digitsOf(1250)).toBe("1250");
        expect(digitsOf(undefined)).toBe("");
        expect(digitsOf(0)).toBe("");
    });
});

describe("a draft priced at sale", () => {
    const area = { id: "terrace", prices: { misc: 999 }, surchargeKind: "none", surchargeValue: 0, minimumSpend: 0 };

    it("costs the amount typed, whatever the area's price", () => {
        expect(draftPrice({ id: "misc", price: 0 }, area, 1, [], 1250).unitPrice).toBe(1250);
        expect(draftPrice({ id: "misc", price: 0 }, area, 1, []).unitPrice).toBe(999);
    });

    it("goes again at the amount typed last time on 'same again'", () => {
        const at = "2026-12-01T12:00:00.000Z";
        const lines = [
            { productId: "misc", quantity: 1, course: 0, note: "", status: "sent", sentAt: at, modifiers: [], unitPrice: 1250 },
            { productId: "beer", quantity: 2, course: 0, note: "", status: "sent", sentAt: at, modifiers: [], unitPrice: 250 }
        ];
        const products = [
            { id: "misc", available: true, modifiers: [], openPrice: true },
            { id: "beer", available: true, modifiers: [] }
        ];
        const round = repeatRound(lines, products);
        expect(round.lines.find((l) => l.product.id === "misc")?.price).toBe(1250);
        expect(round.lines.find((l) => l.product.id === "beer")).not.toHaveProperty("price");
    });

    it("is never ordered by a guest from the phone or the kiosk", () => {
        expect(selfOrderable({ openPrice: true })).toBe(false);
        expect(selfOrderable({ openPrice: false })).toBe(true);
        expect(selfOrderable({})).toBe(true);
    });

    it("keeps its flag when an older screen or the API saves without it", () => {
        const base = { id: null, categoryId: "0196f1d2-0000-7000-8000-0000000000c1", name: "Varios", price: 0, taxRateBp: 1000 };
        expect(productInput.parse(base).openPrice).toBeUndefined();
        expect(productInput.parse({ ...base, openPrice: true }).openPrice).toBe(true);
    });
});

describe("moving a list one step", () => {
    it("moves up and down, and stops at the ends", () => {
        expect(moveItem(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
        expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
        const list = ["a", "b"];
        expect(moveItem(list, 0, -1)).toBe(list);
        expect(moveItem(list, 1, 1)).toBe(list);
        expect(moveItem(list, 5, -1)).toBe(list);
    });

    it("knows when nothing moved", () => {
        expect(sameOrder(["a", "b"], ["a", "b"])).toBe(true);
        expect(sameOrder(["a", "b"], ["b", "a"])).toBe(false);
        expect(sameOrder(["a"], ["a", "b"])).toBe(false);
    });
});
