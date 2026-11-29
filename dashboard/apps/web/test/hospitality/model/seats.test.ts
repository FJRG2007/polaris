/**
 * Split by seat: a seat's chip chooses that guest's lines, a second tap takes
 * them off, and paying every seat plus the shared lines adds up to the check
 * to the cent, discounts included.
 */

import { describe, expect, it } from "vitest";
import { itemsDue, orderTotals } from "@polaris-app/hospitality/src/model/pricing";
import { seatChosen, seatLineIds, seatsOn, toggleSeat } from "@polaris-app/hospitality/src/model/seats";

const line = (id: string, seat: number, unitPrice: number, quantity = 1) => ({ id, seat, unitPrice, quantity, taxRateBp: 1000, modifiers: [], status: "sent" });

describe("hospitality split by seat", () => {
    const lines = [line("a", 1, 333), line("b", 2, 1250), line("c", 0, 499, 3), line("d", 1, 101), line("e", 3, 777)];

    it("lists the seats with lines, lowest first, never the shared seat", () => {
        expect(seatsOn(lines)).toEqual([1, 2, 3]);
        expect(seatsOn([line("x", 0, 100)])).toEqual([]);
        expect(seatLineIds(lines, 1)).toEqual(["a", "d"]);
    });

    it("a tap chooses the seat's lines, a second tap takes them off, other choices kept", () => {
        const once = toggleSeat(lines, 1, new Set(["c"]));
        expect([...once].sort()).toEqual(["a", "c", "d"]);
        expect(seatChosen(lines, 1, once)).toBe(true);
        const twice = toggleSeat(lines, 1, once);
        expect([...twice]).toEqual(["c"]);
    });

    it("a seat half chosen by hand is completed, not cleared", () => {
        expect([...toggleSeat(lines, 1, new Set(["a"]))].sort()).toEqual(["a", "d"]);
    });

    it("every seat paid plus the shared lines is the check, to the cent, with an order discount", () => {
        for (const discount of [null, { kind: "percent" as const, value: 1300, reason: "x" }, { kind: "amount" as const, value: 997, reason: "x" }]) {
            const total = orderTotals(lines, discount, true).total;
            const parts = [...seatsOn(lines), 0].map((s) => itemsDue(lines, total, new Set(seatLineIds(lines, s))));
            expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
            expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
        }
    });
});
