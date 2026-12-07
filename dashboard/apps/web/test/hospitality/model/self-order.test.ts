/**
 * Self-order's rules, read the same by the phone, the kiosk and the server: a
 * round's limits, the basket (the same dish with the same choices and note
 * adds up, never past the limits), the server's check (prices from the menu,
 * what is sold out or off the menu named by product, choices that do not fit
 * refused), the state a guest reads, and the one predicate that says whether a
 * product is ordered from the phone at all.
 */

import { describe, expect, it } from "vitest";
import {
    addToBasket,
    basketTotal,
    checkRound,
    guestPostInput,
    guestRoundInput,
    guestRoundState,
    MAX_LINE_QUANTITY,
    MAX_ROUND_LINES,
    MAX_ROUND_UNITS,
    roundFromBasket,
    selfOrderable,
    setBasketQuantity,
    unavailableLines,
    withoutProducts,
    type BasketLine,
    type CatalogItem
} from "@polaris-app/hospitality/src/model/self-order";

const P1 = "0196f1d2-0000-7000-8000-0000000000c1";
const P2 = "0196f1d2-0000-7000-8000-0000000000c2";
const ROUND = "0196f1d2-0000-7000-8000-0000000000e1";

const groups = [{ id: "g1", min: 1, max: 1, options: [{ id: "rare", name: "Rare", price: 0 }, { id: "done", name: "Done", price: 0 }] }, { id: "g2", min: 0, max: 2, options: [{ id: "egg", name: "Egg", price: 150 }] }];

function item(id: string, over: Partial<CatalogItem> = {}): CatalogItem {
    return { id, name: id === P1 ? "Bravas" : "Burger", price: id === P1 ? 550 : 1200, available: true, onSale: true, groups: id === P1 ? [] : groups, ...over };
}

describe("a guest round's input", () => {
    const line = { productId: P1, quantity: 1 };

    it("takes a bounded round with a client-made id, and no price at all", () => {
        const parsed = guestRoundInput.parse({ id: ROUND, lines: [{ ...line, unitPrice: 1 }] });
        expect(parsed).toEqual({ id: ROUND, name: "", lines: [{ productId: P1, quantity: 1, modifierIds: [], note: "" }] });
    });

    it("refuses too many lines, too many of one thing, too many in all, long notes and names", () => {
        expect(guestRoundInput.safeParse({ id: ROUND, lines: [] }).success).toBe(false);
        expect(guestRoundInput.safeParse({ id: ROUND, lines: Array.from({ length: MAX_ROUND_LINES + 1 }, () => line) }).success).toBe(false);
        expect(guestRoundInput.safeParse({ id: ROUND, lines: [{ ...line, quantity: MAX_LINE_QUANTITY + 1 }] }).success).toBe(false);
        expect(guestRoundInput.safeParse({ id: ROUND, lines: Array.from({ length: 4 }, () => ({ ...line, quantity: 20 })) }).success).toBe(false);
        expect(guestRoundInput.safeParse({ id: ROUND, lines: [{ ...line, note: "x".repeat(141) }] }).success).toBe(false);
        expect(guestRoundInput.safeParse({ id: ROUND, name: "x".repeat(41), lines: [line] }).success).toBe(false);
        expect(guestRoundInput.safeParse({ id: "not-a-uuid", lines: [line] }).success).toBe(false);
    });

    it("takes a call or a round on the public route, with a well-formed token and phone id only", () => {
        const token = "a".repeat(24);
        expect(guestPostInput.safeParse({ action: "call", token, phoneId: "p".repeat(20), kind: "bill" }).success).toBe(true);
        expect(guestPostInput.safeParse({ action: "call", token, phoneId: "p".repeat(20), kind: "manager" }).success).toBe(false);
        expect(guestPostInput.safeParse({ action: "call", token: "../x", phoneId: "p".repeat(20), kind: "bill" }).success).toBe(false);
        expect(guestPostInput.safeParse({ action: "round", token, phoneId: "short", round: { id: ROUND, lines: [line] } }).success).toBe(false);
    });
});

describe("the basket", () => {
    const products = new Map([
        [P1, { id: P1, price: 550, soldOut: false }],
        [P2, { id: P2, price: 1200, soldOut: false, groups }]
    ]);

    it("adds the same dish with the same choices and note to its line, anything else to a new one", () => {
        let basket: BasketLine[] = [];
        basket = addToBasket(basket, { productId: P1, quantity: 1, modifierIds: [], note: "" }, "a");
        basket = addToBasket(basket, { productId: P1, quantity: 1, modifierIds: [], note: "" }, "b");
        basket = addToBasket(basket, { productId: P1, quantity: 1, modifierIds: [], note: "spicy" }, "c");
        basket = addToBasket(basket, { productId: P2, quantity: 1, modifierIds: ["egg", "rare"], note: "" }, "d");
        basket = addToBasket(basket, { productId: P2, quantity: 1, modifierIds: ["rare", "egg"], note: "" }, "e");
        expect(basket.map((l) => [l.key, l.quantity])).toEqual([["a", 2], ["c", 1], ["d", 2]]);
        expect(basketTotal(basket, products)).toBe(3 * 550 + 2 * 1350);
    });

    it("never goes past one line's or one round's limits", () => {
        let basket: BasketLine[] = [{ key: "a", productId: P1, quantity: MAX_LINE_QUANTITY, modifierIds: [], note: "" }];
        expect(addToBasket(basket, { productId: P1, quantity: 1, modifierIds: [], note: "" }, "b")).toEqual(basket);
        basket = setBasketQuantity(basket, "a", 99);
        expect(basket[0]?.quantity).toBe(MAX_LINE_QUANTITY);
        const full: BasketLine[] = Array.from({ length: 3 }, (_, i) => ({ key: `k${i}`, productId: P1, quantity: 20, modifierIds: [], note: `n${i}` }));
        expect(full.reduce((s, l) => s + l.quantity, 0)).toBe(MAX_ROUND_UNITS);
        expect(addToBasket(full, { productId: P2, quantity: 1, modifierIds: [], note: "" }, "z")).toEqual(full);
        expect(setBasketQuantity(full, "k0", 0).map((l) => l.key)).toEqual(["k1", "k2"]);
    });

    it("marks lines whose dish is sold out or gone, and drops what the server could not take", () => {
        const basket: BasketLine[] = [
            { key: "a", productId: P1, quantity: 1, modifierIds: [], note: "" },
            { key: "b", productId: P2, quantity: 1, modifierIds: ["rare"], note: "" },
            { key: "c", productId: "gone", quantity: 1, modifierIds: [], note: "" }
        ];
        expect(unavailableLines(basket, new Map([...products, [P1, { id: P1, price: 550, soldOut: true }]]))).toEqual(["a", "c"]);
        expect(withoutProducts(basket, [P1]).map((l) => l.key)).toEqual(["b", "c"]);
        expect(roundFromBasket(ROUND, "  Ana ", basket.slice(0, 1))).toEqual({ id: ROUND, name: "Ana", lines: [{ productId: P1, quantity: 1, modifierIds: [], note: "" }] });
    });
});

describe("the server's check of a round", () => {
    const catalog = new Map([[P1, item(P1)], [P2, item(P2)]]);

    it("prices every line from the menu with its options", () => {
        const check = checkRound([{ productId: P1, quantity: 2, modifierIds: [], note: " hot " }, { productId: P2, quantity: 1, modifierIds: ["done", "egg"], note: "" }], catalog);
        expect(check).toEqual({
            ok: true,
            total: 2 * 550 + 1350,
            lines: [
                { productId: P1, name: "Bravas", quantity: 2, modifierIds: [], modifiers: [], note: "hot", unitPrice: 550 },
                { productId: P2, name: "Burger", quantity: 1, modifierIds: ["done", "egg"], modifiers: [{ id: "done", name: "Done", price: 0 }, { id: "egg", name: "Egg", price: 150 }], note: "", unitPrice: 1200 }
            ]
        });
    });

    it("names what is sold out, off the menu, unknown, or missing a required choice", () => {
        const check = checkRound(
            [{ productId: P1, quantity: 1, modifierIds: [], note: "" }, { productId: P2, quantity: 1, modifierIds: [], note: "" }, { productId: "nope", quantity: 1, modifierIds: [], note: "" }],
            new Map([[P1, item(P1, { available: false })], [P2, item(P2)]])
        );
        expect(check).toEqual({ ok: false, soldOut: [P1], unavailable: ["nope"], invalid: [P2] });
        expect(checkRound([{ productId: P1, quantity: 1, modifierIds: [], note: "" }], new Map([[P1, item(P1, { onSale: false })]]))).toMatchObject({ ok: false, unavailable: [P1] });
    });
});

describe("what a guest reads", () => {
    it("follows the round from received to ready, or rejected", () => {
        expect(guestRoundState("pending", [])).toBe("received");
        expect(guestRoundState("rejected", ["sent"])).toBe("rejected");
        expect(guestRoundState("accepted", ["pending"])).toBe("accepted");
        expect(guestRoundState("accepted", ["sent", "ready"])).toBe("kitchen");
        expect(guestRoundState("accepted", ["ready", "served", "void"])).toBe("ready");
        expect(guestRoundState("accepted", ["void"])).toBe("accepted");
    });

    it("orders from the phone only a product with no kind, or a plain one", () => {
        expect(selfOrderable({})).toBe(true);
        expect(selfOrderable({ kind: "plain" })).toBe(true);
        expect(selfOrderable({ kind: null })).toBe(true);
        expect(selfOrderable({ kind: "setMenu" })).toBe(false);
        expect(selfOrderable({ setMenu: { courses: [] } })).toBe(false);
        expect(selfOrderable({ setMenu: null })).toBe(true);
    });
});
