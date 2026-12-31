/** A round sent again after a lost answer: only what the server has not got stays in the basket. */

import { describe, expect, it } from "vitest";
import { basketLeft, type BasketLine } from "@polaris-app/hospitality/src/model/self-order";

const item = (key: string, productId: string, quantity: number): BasketLine => ({ key, productId, quantity, modifierIds: [], note: "" });

describe("the basket after a round arrives", () => {
    it("keeps what was added after the first attempt", () => {
        const basket = [item("a", "beer", 3), item("b", "soup", 1)];
        expect(basketLeft(basket, [{ productId: "beer", modifierIds: [], note: "", quantity: 2 }])).toEqual([item("a", "beer", 1), item("b", "soup", 1)]);
    });

    it("empties when all of it arrived", () => {
        expect(basketLeft([item("a", "beer", 2)], [{ productId: "beer", modifierIds: [], note: "", quantity: 2 }])).toEqual([]);
    });
});
